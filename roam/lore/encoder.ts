import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Server only. No shell, ports, network client, user-controlled paths, model
// repository code, text in arguments, or logging of requests and responses.
const root = join(homedir(), ".local/share/lore/bekko-a25m-v1");
const python = join(root, "venv/bin/python");
export const installed = () =>
  [python, join(root, "tokenizer.json"), join(root, "onnx/model.onnx")].every((p) => existsSync(p));
const program = String.raw`
import base64, hashlib, json, sys
import numpy as np, onnxruntime as ort, tokenizers

def checked(file, digest):
    with open(file, 'rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != digest: sys.exit(1)
    return file

tok = tokenizers.Tokenizer.from_file(checked('tokenizer.json', '8bd47075711f75a143d1b78e01a41cc65c1c591b00d3cfeffc23db07adce1392'))
tok.enable_truncation(max_length=128)
tok.no_padding()
opt = ort.SessionOptions()
opt.intra_op_num_threads = 2
opt.inter_op_num_threads = 1
opt.add_session_config_entry('session.intra_op.allow_spinning', '0')
model = ort.InferenceSession(checked('onnx/model.onnx', 'd676a3d4f769e63de4bf6778068761eced1721f29b1b6909e94b3f9544e2edd3'), opt, providers=['CPUExecutionProvider'])

def encode(text):
    ids = np.array([tok.encode(text).ids], dtype=np.int64)
    state = model.run(None, {'input_ids': ids, 'attention_mask': np.ones_like(ids)})[0]
    mean = state[0].mean(axis=0)
    return (mean / np.linalg.norm(mean)).astype('<f4').tobytes()

while True:
    data = sys.stdin.buffer.readline(65536)
    if not data: break
    print(base64.b64encode(b''.join(map(encode, json.loads(data)))).decode('ascii'), flush=True)
    del data
`;

export type Encode = (texts: string[], signal?: AbortSignal) => Promise<Float32Array[] | undefined>;

// One lazy model per server. Contention falls back to word search rather than
// queueing other people's requests. A late reply cannot reach the next call.
export class LocalEncoder {
  private child?: ChildProcessWithoutNullStreams;
  private pending?: (line?: string) => void;
  private idle?: ReturnType<typeof setTimeout>;
  private retryAt = 0;

  close() {
    clearTimeout(this.idle);
    this.child?.kill("SIGKILL");
    this.child = undefined;
    this.pending?.();
  }

  private start() {
    const child = spawn(python, ["-I", "-B", "-u", "-c", program], {
      cwd: root,
      env: { OPENBLAS_NUM_THREADS: "1", TOKENIZERS_PARALLELISM: "false" },
    });
    this.child = child;
    const fail = () => {
      if (this.child !== child) return;
      this.retryAt = Date.now() + 60_000;
      this.close();
    };
    child.on("error", fail).on("close", fail);
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on("error", fail);
    child.stderr.resume();
    let buffer = "";
    child.stdout.setEncoding("ascii").on("data", (chunk) => {
      if (this.child !== child) return;
      buffer += chunk;
      if (buffer.length > 16 * 2048 + 1 || !this.pending) return fail();
      if (buffer.endsWith("\n")) {
        const line = buffer.slice(0, -1);
        buffer = "";
        this.pending(line);
      }
    });
    return child;
  }

  readonly encode: Encode = async (texts, signal) => {
    if (
      this.pending ||
      signal?.aborted ||
      Date.now() < this.retryAt ||
      !texts.length ||
      texts.length > 16 ||
      texts.some((t) => !t || t.length > 512)
    )
      return;
    clearTimeout(this.idle);
    const cold = !this.child;
    try {
      const child = this.child ?? this.start();
      const line = await new Promise<string | undefined>((resolve) => {
        const abort = () => this.close();
        const timer = setTimeout(
          () => {
            this.retryAt = Date.now() + 60_000;
            abort();
          },
          cold ? 3000 : 600,
        );
        signal?.addEventListener("abort", abort, { once: true });
        this.pending = (value) => {
          this.pending = undefined;
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          resolve(value);
        };
        child.stdin.write(JSON.stringify(texts) + "\n");
      });
      if (!line || line.length !== texts.length * 2048) return;
      const bytes = Buffer.from(line, "base64");
      if (bytes.length !== texts.length * 1536) return;
      const vectors = texts.map((_, i) =>
        Float32Array.from({ length: 384 }, (_, j) => bytes.readFloatLE(i * 1536 + j * 4)),
      );
      if (vectors.every((v) => v.every(Number.isFinite))) return vectors;
    } catch {
      this.close();
    } finally {
      if (this.child) this.idle = setTimeout(() => this.close(), 5 * 60_000).unref();
    }
    return undefined;
  };
}

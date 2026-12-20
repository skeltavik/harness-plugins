import { pilot, ctx, request } from '../fake-provider/durable.mjs';
const f = await pilot(process.argv[2], { crash: true });
await (await f.root.submit(request, ctx)).wait(ctx);
throw Error('Expected the child to terminate during generation');

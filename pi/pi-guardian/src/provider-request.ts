export async function awaitProvider<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
	signal.throwIfAborted();
	const cancelled = Promise.withResolvers<never>();
	const onAbort = () => cancelled.reject(signal.reason);
	signal.addEventListener("abort", onAbort, { once: true });
	try {
		// A stalled adapter can ignore the signal, so also bound our own wait.
		const result = await Promise.race([cancelled.promise, Promise.resolve().then(() => {
			signal.throwIfAborted();
			return run();
		})]);
		signal.throwIfAborted();
		return result;
	} finally {
		signal.removeEventListener("abort", onAbort);
	}
}

export async function withProviderDeadline<T>(
	timeoutMs: number, parentSignals: readonly (AbortSignal | undefined)[], run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const deadline = new AbortController();
	const parents = parentSignals.filter((signal) => signal !== undefined);
	const signal = parents.length ? AbortSignal.any([...parents, deadline.signal]) : deadline.signal;
	signal.throwIfAborted();
	const timer = setTimeout(() => deadline.abort(), timeoutMs);
	try {
		return await awaitProvider(signal, () => run(signal));
	} finally {
		clearTimeout(timer);
	}
}

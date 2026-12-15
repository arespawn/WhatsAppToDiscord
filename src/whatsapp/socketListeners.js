// Baileys and the call transport share these emitters. Only remove our callbacks.
const disposers = new WeakMap();

export function disposeSocketListeners(client) {
	disposers.get(client)?.();
}

export function createSocketListeners(client, cleanup) {
	disposeSocketListeners(client);
	const listeners = [];
	const subscribe = (emitter) => (event, callback) => {
		emitter.on(event, callback);
		listeners.push({ emitter, event, callback });
	};
	disposers.set(client, () => {
		disposers.delete(client);
		for (const { emitter, event, callback } of listeners) {
			const remove = emitter.off ?? emitter.removeListener;
			remove?.call(emitter, event, callback);
		}
		cleanup();
	});
	return { onEvent: subscribe(client.ev), onSocket: subscribe(client.ws) };
}

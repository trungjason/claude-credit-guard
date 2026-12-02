'use strict';
// Preloaded into spawned test processes (node --require) so they never reach the network.
globalThis.fetch = async () => { throw new TypeError('network disabled in tests'); };

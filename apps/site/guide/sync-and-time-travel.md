# Sync & Frontier Time-Travel

## `@cadrat/sync` Transports & Session

`@cadrat/sync` is a runtime-agnostic multiplayer transport layer built directly on `CadratStore` and `LoroPresenceStore` (zero DOM or UI framework dependencies):

- **`CadratSyncSession({ store, presence?, transport, roomId, peerId })`**:
  - Announces `hello` on connect (and reconnect) so existing peers respond with their current `snapshot` and ephemeral `presence`.
  - Streams local CRDT updates over `store.subscribeLocalUpdates()` and presence deltas over `presence.subscribeLocalUpdates()`.
  - Pushes its local snapshot on reconnect so concurrent offline edits converge bidirectionally.
- **Included transports**:
  - `BroadcastChannelSyncTransport`: Zero-server multi-tab collaboration across browser tabs on the same origin.
  - `WebSocketSyncTransport`: Runtime-agnostic WebSocket adapter with outbound offline queueing and exponential backoff reconnection.
  - `MemorySyncHub` / `MemorySyncTransport`: Deterministic in-process hub with latency and network-partition controls for tests.

## Loro Frontier Time-Travel

`LoroCadratStore` implements non-destructive version inspection and undoable rollback using Loro's `forkAt()` and `revertTo()`:

- `store.getBlocksAtFrontier(frontier)`: Reads historical blocks from a forked snapshot without detaching or mutating the live document.
- `store.diffFromFrontier(frontier)`: Computes block-level `added`, `modified`, `removed`, and `unchanged` diffs against the current state.
- `store.restoreFrontier(frontier)`: Calls `revertTo()` followed by `invalidateAll()` and an explicit `commit()`, so remote peers receive the rollback over `subscribeLocalUpdates()` and a single `undo()` restores the pre-rollback state.

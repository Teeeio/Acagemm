# Execution backend slot

`createExecutionBackendSlot({backendId,context})` retains stable application ports
while replacing one backend's immutable environment/adapter/package/tool context.
`port(key)` captures one context for each asynchronous operation. `replace` blocks
only this slot while checking outstanding calls and its preparation release
barrier and nested raw probe/AST calls, constructing the replacement and registering its tool with the durable
queue. The queue independently rejects replacement of a backend with unfinished
tasks or raw I/O. Failed replacement keeps all old ports and qualification cache.
Success clears the old resolver cache and publishes the complete new context.

Other backend slots and queue clients are unchanged. This is an in-process
adapter boundary, not a new scheduler, queue, service, execution permission or
Gate. The caller supplies a synchronous constructor and the existing queue's
registration port. No global process environment is mutated.

Verification: `node tests/execution-backend-slot-test.mjs`, CPU ports only.

const runtime=new URL('../client-runtime/agent-runtime.mjs',import.meta.url).href;
const composition=new URL('../client-runtime/local-server.mjs',import.meta.url).href;
export async function resolve(specifier,context,nextResolve){
  const resolved=await nextResolve(specifier,context);
  if(context.parentURL===composition&&resolved.url===runtime)
    return {url:new URL('./reference-runtime-cpu-fixture.mjs',import.meta.url).href,shortCircuit:true};
  return resolved;
}

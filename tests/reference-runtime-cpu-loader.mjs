import {register} from 'node:module';
if(process.env.OPERATOR_HARDWARE_DISABLED!=='1'||process.env.OPERATOR_RUNTIME_MODE!=='reference-fixture')
  throw Error('The CPU reference fixture loader requires explicit hardware-free reference mode.');
register(new URL('./reference-runtime-cpu-hooks.mjs',import.meta.url),import.meta.url);

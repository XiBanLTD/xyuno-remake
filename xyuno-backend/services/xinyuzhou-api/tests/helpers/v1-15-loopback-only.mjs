import {syncBuiltinESMExports} from 'node:module';
import {fullDataNetworkGuard} from './full-data-seed.mjs';

const guard=fullDataNetworkGuard();
syncBuiltinESMExports();
process.on('exit',()=>{
    if(guard.blocked>0) {
        process.stderr.write('V1_15_EGRESS_BLOCKED\n');
        process.exitCode=1;
    }
});

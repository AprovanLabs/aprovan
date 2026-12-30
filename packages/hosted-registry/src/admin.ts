// Operator commands, run inside the container.
//   node dist/admin.js accounts | requests | disable <email|sub> | enable <email|sub>
import { Store, tenantOf } from './store.js';

const store = new Store(process.env.DATA_DIR ?? '/data');
const [cmd, who = ''] = process.argv.slice(2);
const day = (t: number) => new Date(t).toISOString().slice(0, 16);
if (cmd === 'accounts')
  for (const a of store.accounts())
    console.log(
      [
        a.email,
        a.sub,
        `seen ${day(a.seen)}`,
        `${store.used(tenantOf(a.sub))} calls today`,
        a.disabled ? 'disabled' : '',
      ].join('  '),
    );
else if (cmd === 'requests')
  for (const a of store.accounts().filter((x) => x.requested))
    console.log(
      [day(a.requested!), a.email, JSON.stringify(a.note)].join('  '),
    );
else if (cmd === 'disable' || cmd === 'enable') {
  const a = store.find(who);
  if (!a) {
    console.error('No such account');
    process.exit(1);
  }
  store.disable(a.sub, cmd === 'disable');
  console.log(`${a.email} ${cmd}d`);
} else {
  console.error(
    'Usage: admin accounts | requests | disable <who> | enable <who>',
  );
  process.exit(1);
}
store.close();

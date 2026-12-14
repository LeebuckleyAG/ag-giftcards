// Usage: DATABASE_URL=... node scripts/create-user.js <email> "<Name>" <store|cs|admin> [store name]
import { createUser } from '../lib/handler.js';
const [email, name, role, store] = process.argv.slice(2);
if (!email || !name || !role) {
  console.error('Usage: node scripts/create-user.js <email> "<Name>" <store|cs|admin> [store name]');
  process.exit(1);
}
const r = await createUser({ email, name, role, store });
console.log(`Created ${r.user.email} (${r.user.role}). Temporary password (shown once, must be changed at first login):\n${r.temp_password}`);
process.exit(0);

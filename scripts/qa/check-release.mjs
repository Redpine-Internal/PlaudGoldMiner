import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const blocked = /^(?:\.git|\.env(?:\..*)?|gha-creds-.*\.json|.*\.pem|meetings_access(?:\..*)?|local\.db(?:\..*)?|.*\.sqlite3?)$/i;
function check(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || blocked.test(entry.name)) {
      throw new Error('O pacote contém credencial, banco local ou link simbólico.');
    }
    if (entry.isDirectory()) check(join(dir, entry.name));
  }
}
if (!process.argv[2]) throw new Error('Indique o diretório de publicação.');
check(process.argv[2]);

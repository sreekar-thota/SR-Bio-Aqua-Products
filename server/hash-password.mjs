import readline from 'readline';
import { hashPassword } from './auth.js';

const pwd = process.argv[2];
if (pwd) {
  console.log(hashPassword(pwd));
} else {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question('Enter admin password to hash: ', (answer) => {
    rl.close();
    if (!answer) {
      console.error('Password cannot be empty.');
      process.exit(1);
    }
    console.log('\nADMIN_PASSWORD_HASH=' + hashPassword(answer));
  });
}

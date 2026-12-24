/**
 * Fixed-code sign-in for app store reviewers. Stored in the database only; admin has no screen for it.
 * Run it on the server, so the code length matches the server's OTP_LENGTH. From the backend folder:
 *   node scripts/setReviewLogins.mjs user:98XXXXXXXX seller:97XXXXXXXX delivery:96XXXXXXXX
 * It asks for the code (used for every number given) and for a name if the customer is new.
 * Run it again with the same numbers to change the code.
 */
import readline from 'node:readline/promises';
import '../config/environment.js';
import mongoose from 'mongoose';

const entries = process.argv.slice(2).map((arg) => arg.split(':'));
if (!entries.length || entries.some((e) => e.length !== 2)) {
  console.log('Usage: node scripts/setReviewLogins.mjs user:<number> seller:<number> delivery:<number>');
  process.exit(1);
}
const { saveReviewLogin } = await import('../services/reviewLogin.service.js');
const { otpConfig } = await import('../services/sms.service.js');
const { default: ReviewLogin } = await import('../models/ReviewLogin.js');
const { default: User } = await import('../models/User.js');
const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
try {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false });
  await ReviewLogin.createIndexes();
  const code = await ask.question(`Choose the fixed ${otpConfig().length}-digit OTP for these numbers: `);
  for (const [app, phone] of entries) {
    const isNew = app === 'user' && !(await User.exists({ phone }));
    const name = isNew ? await ask.question(`Name for the new customer ${phone}: `) : undefined;
    const saved = await saveReviewLogin({ app, phone, code, name });
    console.log(`Saved: ${saved.app} ${saved.phone} (${saved.name || 'no name'})`);
  }
} catch (error) {
  console.error('Not saved:', error.message);
  process.exitCode = 1;
} finally {
  ask.close();
  await mongoose.disconnect();
}

'use strict';
/**
 * JCN Studio V2 controlled source/public synchronization.
 * DRY RUN by default. Use --apply only after reviewing the planned changes.
 * This does not change database connections, checkout policy, Git, or Vercel.
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const apply = process.argv.includes('--apply');
const expectedBranch = 'integration/studio-v2-unified-orders';
const sourceRoot = path.join(root, 'customer');
const publicRoot = path.join(root, 'public', 'customer');
const files = [
  'html/jcn-customize-v2-phase1.html',
  'js/customer-cart.js',
  'js/customer-checkout.js',
  'js/jcn-studio-v2-review-workflow.js',
  'js/jcn-studio-v2-cart-adapter.js',
  'js/jcn-studio-v2-quote-review.js',
  'js/jcn-studio-v2-cart-contract.js'
];
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const branch = execFileSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8' }).trim();
if (branch !== expectedBranch) throw new Error(`Wrong branch: ${branch}. Required: ${expectedBranch}`);
if (!fs.existsSync(path.join(root, 'package.json')) || !fs.existsSync(path.join(root, 'server.js')))
  throw new Error('Run this script in the JCN-Apparel-System project.');
const plan = files.map(relative => {
  const src = path.join(sourceRoot, relative);
  const dest = path.join(publicRoot, relative);
  if (!fs.existsSync(src)) throw new Error(`Missing required source file: customer/${relative}`);
  const exists = fs.existsSync(dest);
  return { relative, src, dest, status: !exists ? 'MISSING IN PUBLIC' : digest(src) === digest(dest) ? 'MATCH' : 'DIFFERENT' };
});
console.log('\n=== JCN STUDIO V2 SOURCE / PUBLIC AUDIT ===');
for (const { relative, status } of plan) console.log(`${status.padEnd(18)} customer/${relative}`);
const htmlPath = path.join(sourceRoot, 'html/jcn-customize-v2-phase1.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const duplicates = (html.match(/src=["']\.\.\/js\/jcn-studio-v2-cart-contract\.js["']/g) || []).length;
if (duplicates > 1) console.warn(`WARNING: cart-contract script is referenced ${duplicates} times in source HTML. Review separately; this script will not edit it.`);
const changed = plan.filter(entry => entry.status !== 'MATCH');
if (!changed.length) { console.log('PASS: all selected deployment files already match.'); process.exit(0); }
if (!apply) {
  console.log(`\nDRY RUN ONLY: ${changed.length} destination file(s) would be copied. Nothing modified.`);
  console.log('Review customer/ as the source of truth, then run: node scripts/jcn-studio-v2-sync-public.cjs --apply');
  process.exit(0);
}
const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jcn-v2-public-sync-'));
const staged = [];
try {
  // Preserve every pre-existing destination before modifying any file.
  for (const entry of changed) {
    if (fs.existsSync(entry.dest)) {
      const backup = path.join(backupRoot, 'public', 'customer', entry.relative);
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      fs.copyFileSync(entry.dest, backup);
      if (digest(backup) !== digest(entry.dest)) throw new Error(`Backup mismatch: ${entry.relative}`);
    }
  }
  for (const entry of changed) {
    fs.mkdirSync(path.dirname(entry.dest), { recursive: true });
    fs.copyFileSync(entry.src, entry.dest);
    staged.push(entry);
    if (digest(entry.src) !== digest(entry.dest)) throw new Error(`Post-copy mismatch: ${entry.relative}`);
  }
  console.log(`\nPASS: synchronized ${changed.length} file(s); source/public hashes match.`);
  console.log(`Backup of prior public files: ${backupRoot}`);
  console.log('No commits, pushes, deployments, or database operations were performed.');
} catch (error) {
  console.error('SYNC FAILED:', error.message);
  for (const entry of staged.reverse()) {
    const backup = path.join(backupRoot, 'public', 'customer', entry.relative);
    if (fs.existsSync(backup)) fs.copyFileSync(backup, entry.dest);
    else if (fs.existsSync(entry.dest)) fs.unlinkSync(entry.dest);
  }
  console.error(`Existing backup kept at: ${backupRoot}`);
  process.exitCode = 1;
}

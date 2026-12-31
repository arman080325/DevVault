/**
 * Writes the Supabase Auth emails to supabase/templates, ready to paste into
 * the dashboard. Sends nothing and changes nothing in Supabase.
 *
 *   node scripts/build-auth-emails.js
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "supabase/templates");
const jiti = require("jiti")(ROOT, { interopDefault: true });
const { buildAuthEmailTemplates } = jiti(path.join(ROOT, "src/lib/email/auth-templates.ts"));

fs.mkdirSync(OUT, { recursive: true });
for (const { name, dashboardName, subject, html } of buildAuthEmailTemplates()) {
  fs.writeFileSync(path.join(OUT, `${name}.html`), `${html}\n`);
  console.log(`✓ ${name}.html  ${dashboardName}  "${subject}"`);
}

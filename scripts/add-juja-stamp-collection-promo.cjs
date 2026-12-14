const fs = require('node:fs');
const crypto = require('node:crypto');
const { Client } = require('pg');
const sharp = require('sharp');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');

for (const file of ['.env.local', '.env.r2-migration']) {
  if (!fs.existsSync(file)) continue;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([^#=]+)=(.*)$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
}

const details = `✨ Your sips, your reward! ✨

The JUJA 2027 Digital Stamp Collection is here! 🧋

👜 Collect 15 stamps to claim a FREE JUJA tote bag
OR keep collecting to 25 stamps for a FREE blue or green tumbler! 💙💚

For the full 25-stamp card, collect 5 Signature drink stamps + 20 other drink stamps.

📲 Link your loyalty account to your customer account to earn JUJA stamps automatically on eligible drinks.

📅 December 1, 2026–January 15, 2027

Free and redeemed items don’t earn stamps. Refunds reverse stamps. Stamp-earning drinks don’t earn loyalty points.

#JujaBrewAndBites #JUJA2027 #JujaDigitalStamps #SipCollectRedeem`;

(async () => {
  const body = fs.readFileSync('output/promos/juja-2027-tote-and-tumblers-960x788.png');
  const metadata = await sharp(body).metadata();
  if (metadata.width !== 960 || metadata.height !== 788) throw new Error('Expected 960 × 788 artwork.');
  const key = `promos/juja-2027-stamp-collection-${crypto.createHash('sha256').update(body).digest('hex').slice(0, 12)}.png`;
  const base = String(process.env.CLOUDFLARE_R2_PUBLIC_URL || '').replace(/\/$/, '');
  const id = 'juja-2027-digital-stamp-collection';
  const content = {
    title: 'Your sips, your reward!', label: 'JUJA 2027 Digital Stamp Collection',
    offer: '15 stamps: FREE tote bag, or continue to 25 for a FREE blue or green tumbler',
    schedule: 'December 1, 2026 – January 15, 2027',
    details, image: `${base}/${key}`, width: metadata.width, height: metadata.height,
    requiresId: false, tone: 'bg-emerald-50 text-emerald-900',
  };
  if (!process.argv.includes('--apply')) {
    console.log(JSON.stringify({ id, content, starts_on: '2026-12-01', ends_on: '2027-01-15', sort_order: 0 }, null, 2));
    return;
  }
  if (!base.startsWith('https://')) throw new Error('R2 public URL is missing.');
  const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 10000 });
  await db.connect();
  try {
    await db.query('select id from public.public_promo_cards limit 1');
    const r2 = new S3Client({ region: 'auto', endpoint: process.env.CLOUDFLARE_R2_ENDPOINT || `https://${process.env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: process.env.CLOUDFLARE_R2_ACCESS_KEY_ID, secretAccessKey: process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY } });
    await r2.send(new PutObjectCommand({ Bucket: process.env.CLOUDFLARE_R2_BUCKET || 'juja-assets', Key: key, Body: body,
      ContentType: 'image/png', CacheControl: 'public, max-age=31536000, immutable' }));
    const response = await fetch(content.image);
    if (!response.ok || !Buffer.from(await response.arrayBuffer()).equals(body)) throw new Error('Uploaded artwork failed verification.');
    await db.query(`insert into public.public_promo_cards(id,content,is_active,starts_on,ends_on,sort_order)
      values($1,$2::jsonb,true,'2026-12-01','2027-01-15',0)
      on conflict(id) do update set content=excluded.content,is_active=true,starts_on=excluded.starts_on,
        ends_on=excluded.ends_on,sort_order=excluded.sort_order`, [id, JSON.stringify(content)]);
    const row = (await db.query(`select id,is_active,starts_on::text,ends_on::text,content->>'image' image,
      content->>'details'=$2 copy_matches from public.public_promo_cards where id=$1`, [id, details])).rows[0];
    console.log(JSON.stringify(row));
    console.log('Published shared promo entry; artwork verified byte for byte.');
  } finally { await db.end(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });

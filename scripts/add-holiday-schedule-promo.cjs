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
const details = `The most wonderful time of the year is here! Celebrate the festive season with your favorite drinks, delicious bites, and special moments at JUJA Brew & Bites®! ❤️

Please take note of our adjusted holiday operating hours:
🎅 December 24 – 10AM to 6PM
🎄 December 25 – CLOSED
✨ December 30 – 10AM to 12MN
🎆 December 31 – 10AM to 6PM
🎉 January 1 – CLOSED

Plan your visits ahead and make your holiday celebrations extra special with JUJA!
Thank you for your continued love and support throughout the year. May your holidays be filled with warmth, happiness, good food, and great coffee! ☕❤️

Merry Christmas and a Prosperous New Year from your JUJA family!`;

(async () => {
  const body = fs.readFileSync('public/promos/juja-holiday-store-schedule-2026.png');
  const metadata = await sharp(body).metadata();
  const key = `promos/juja-holiday-store-schedule-2026-${crypto.createHash('sha256').update(body).digest('hex').slice(0,12)}.png`;
  const base = String(process.env.CLOUDFLARE_R2_PUBLIC_URL || '').replace(/\/$/, '');
  const content = {
    title: '🎄 HOLIDAY STORE SCHEDULE 🎄', label: 'Holiday Store Schedule',
    offer: 'JUJA holiday operating hours', schedule: 'December 24, 2026 – January 1, 2027',
    details, image: `${base}/${key}`, width: metadata.width, height: metadata.height,
    requiresId: false, tone: 'bg-rose-50 text-rose-900',
  };
  if (!process.argv.includes('--apply')) { console.log(JSON.stringify({content,starts_on:'2026-11-29',ends_on:'2027-01-01'},null,2)); return; }
  if (!base.startsWith('https://')) throw new Error('R2 public URL is missing.');
  const db = new Client({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false}});
  await db.connect();
  try {
    await db.query('select id from public.public_promo_cards limit 1');
    const r2 = new S3Client({region:'auto',endpoint:process.env.CLOUDFLARE_R2_ENDPOINT || `https://${process.env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,credentials:{accessKeyId:process.env.CLOUDFLARE_R2_ACCESS_KEY_ID,secretAccessKey:process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY}});
    await r2.send(new PutObjectCommand({Bucket:process.env.CLOUDFLARE_R2_BUCKET || 'juja-assets',Key:key,Body:body,ContentType:'image/png',CacheControl:'public, max-age=31536000, immutable'}));
    await db.query(`insert into public.public_promo_cards(id,content,is_active,starts_on,ends_on,sort_order)
      values($1,$2::jsonb,true,'2026-11-29','2027-01-01',0)
      on conflict(id) do update set content=excluded.content,is_active=true,starts_on=excluded.starts_on,ends_on=excluded.ends_on`,
      ['holiday-store-schedule-2026',JSON.stringify(content)]);
    const result = await db.query(`select id,content->>'image' as image,content->>'details'=$1 as copy_matches,is_active,
      starts_on::text,ends_on::text from public.public_promo_cards where id=$2`,[details,'holiday-store-schedule-2026']);
    console.log(JSON.stringify(result.rows));
    const response=await fetch(content.image);
    if(!response.ok)throw new Error(`Artwork verification failed: ${response.status}`);
    const remote=Buffer.from(await response.arrayBuffer());
    if(!remote.equals(body))throw new Error('Uploaded artwork differs from source.');
    console.log('Verified: public artwork matches the original PNG byte for byte.');
  } finally {await db.end();}
})().catch(error=>{console.error(error.message);process.exitCode=1;});

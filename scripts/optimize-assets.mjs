/**
 * Asset optimisation pipeline.
 *
 * Source files live in /assets-source (full-resolution originals, never shipped).
 * This script writes web-ready derivatives to /public/media:
 *   - images  → AVIF + WebP + JPEG at several widths (for <picture> + srcset)
 *   - video   → cropped, muted H.264 MP4 + VP9 WebM, plus poster frames
 *
 * Usage:  npm run assets:optimize
 * Requires: sharp (devDependency). Video steps require ffmpeg on PATH and are
 * skipped with a warning when it is not available.
 *
 * To replace an asset: drop your final file in the matching assets-source
 * folder with the same file name, then re-run this script.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => join(root, 'assets-source', p);
const out = (p) => join(root, 'public', 'media', p);

/** Wedding-party portrait file names in assets-source/wedding-party (keep in sync with src/config/media.ts). */
const WEDDING_PARTY = [
  'giulia-rossi', 'rafael-duarte', 'fiona-oconnell', 'meera-patel', 'freja-sorensen', 'kenji-nakamura', 'julien-moreau', 'arjun-patel',
  'lucia-castellano', 'mateo-castellano', 'margaret-hartley', 'richard-hartley', 'clara-whitmore', 'astrid-sorensen', 'tobi-okafor',
];

/** Image jobs: source → output basename + widths. Keep in sync with src/config/media.ts */
const IMAGES = [
  { in: 'couple/garden-portrait.jpg', out: 'couple/garden-portrait', widths: [640, 960, 1440, 2048], quality: { avif: 52, webp: 72, jpg: 76 } },
  { in: 'venue/villa-illustration.jpg', out: 'venue/villa-illustration', widths: [640, 1024, 1600], quality: { avif: 55, webp: 74, jpg: 78 } },
  { in: 'invitation/photo-strip-flatlay.jpg', out: 'invitation/photo-strip-flatlay', widths: [640, 1024, 1600, 2400], quality: { avif: 55, webp: 74, jpg: 78 } },
  // Love-story chapter photos supplied by the couple (3:4 originals, cropped to 4:5 polaroid prints).
  { in: 'couple/story-kiss.jpg', out: 'couple/story-kiss', widths: [400, 720], crop: { left: 0, top: 0.03, width: 1, height: 0.9375 }, quality: { avif: 56, webp: 74, jpg: 78 } },
  { in: 'couple/story-walk.jpg', out: 'couple/story-walk', widths: [400, 720], crop: { left: 0, top: 0.0625, width: 1, height: 0.9375 }, quality: { avif: 56, webp: 74, jpg: 78 } },
  { in: 'couple/story-villa.jpg', out: 'couple/story-villa', widths: [400, 720], crop: { left: 0, top: 0.0625, width: 1, height: 0.9375 }, quality: { avif: 56, webp: 74, jpg: 78 } },
  // Dress-code inspiration cards (4:5).
  ...['soft-florals', 'summer-tailoring', 'evening-layers'].map((n) => ({ in: `dress-code/${n}.jpg`, out: `dress-code/${n}`, widths: [400, 720], crop: { left: 0, top: 0.03, width: 1, height: 0.9375 }, quality: { avif: 56, webp: 74, jpg: 78 } })),
  // Wedding-party portraits (square originals, cropped to a 4:5 head-and-shoulders frame for the oval).
  ...WEDDING_PARTY.map((n) => ({ in: `wedding-party/${n}.jpg`, out: `wedding-party/${n}`, widths: [320, 480], crop: { left: 0.2, top: 0.03, width: 0.6, height: 0.75 }, quality: { avif: 56, webp: 74, jpg: 78 } })),
  // Interim backdrop for the letter scene: the ivy hedge on the right of the garden portrait.
  { in: 'couple/garden-portrait.jpg', out: 'letter/ivy-hedge', widths: [480, 800], crop: { left: 0.712, top: 0, width: 0.288, height: 0.66 }, quality: { avif: 50, webp: 70, jpg: 74 } },
  // Pending photography (see ASSET_REQUIREMENTS.md). Skipped with a warning until the file exists.
  { in: 'letter/ivy-facade.jpg', out: 'letter/ivy-facade', widths: [768, 1280, 1920, 2752], quality: { avif: 50, webp: 70, jpg: 74 } },
  { in: 'letter/photobooth-ring.jpg', out: 'letter/photobooth-ring', widths: [400, 720], crop: { left: 0, top: 0.02, width: 1, height: 0.9375 }, quality: { avif: 56, webp: 74, jpg: 78 } },
  // Vintage Polaroid couple portrait for the invitation reveal screen (square 1:1 crop centered on the couple).
  { in: 'letter/garden-couple-polaroid.jpg', out: 'letter/garden-couple-polaroid', widths: [400, 720], crop: { left: 0, top: 0.14, width: 1, height: 0.7461 }, quality: { avif: 58, webp: 78, jpg: 82 } },
  { in: 'venue/villa-hillside.jpg', out: 'venue/villa-hillside', widths: [640, 1024, 1600], quality: { avif: 55, webp: 74, jpg: 78 } },
  // The couple's ivory wax seal (transparent PNG): AVIF + WebP + PNG, alpha preserved.
  { in: 'envelope/wax-seal.png', out: 'envelope/wax-seal', widths: [160, 320, 480], alpha: true, quality: { avif: 60, webp: 82 } },
  { in: 'couple/garden-portrait.jpg', out: 'couple/garden-oval', widths: [480, 800], crop: { left: 0.4, top: 0.22, width: 0.22, height: 0.62 }, quality: { avif: 55, webp: 74, jpg: 78 } },
];

/** Video job: the envelope opening animation. */
const VIDEO = {
  in: 'animations/envelope-opening.mp4',
  out: 'envelope/envelope-opening',
  // The source is 1920×1080 with the envelope centred between x≈418 and x≈1503.
  // We crop to 1200×1080 so the envelope fills portrait phone screens without being cut.
  crop: 'crop=1200:1080:360:0',
  width: 1000,
  // The opening is retimed to exactly this many seconds. Every source frame is
  // kept and simply shown faster (no frames dropped, nothing cut from the end),
  // so the motion stays as fluid as the original. Keep in sync with
  // envelopeVideo.durationSeconds in src/config/media.ts.
  durationSeconds: 6,
};

/** Number of video frames in the source, via ffprobe. */
function countFrames(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file]);
  return Number(String(out).trim());
}

function ensureDir(file) {
  mkdirSync(dirname(file), { recursive: true });
}

async function processImage(job) {
  const input = src(job.in);
  if (!existsSync(input)) {
    console.warn(`  ! missing ${job.in} — skipped (placeholder will be shown)`);
    return;
  }
  let source = await sharp(input).toBuffer();
  if (job.rotate) {
    // Straighten tilted source photography (e.g. the photo strip) before cropping.
    source = await sharp(source).rotate(job.rotate, { background: '#f6f0e7' }).toBuffer();
  }
  let base = sharp(source);
  if (job.crop) {
    const meta = await sharp(source).metadata();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    base = base.extract({
      left: Math.round(job.crop.left * w),
      top: Math.round(job.crop.top * h),
      width: Math.round(job.crop.width * w),
      height: Math.round(job.crop.height * h),
    });
  }
  const buffer = await base.toBuffer();
  for (const width of job.widths) {
    const resized = sharp(buffer).resize({ width, withoutEnlargement: true });
    const target = out(`${job.out}-${width}`);
    ensureDir(target);
    await resized.clone().avif({ quality: job.quality.avif, effort: 5 }).toFile(`${target}.avif`);
    await resized.clone().webp({ quality: job.quality.webp }).toFile(`${target}.webp`);
    if (job.alpha) await resized.clone().png({ compressionLevel: 9, palette: true, quality: 85 }).toFile(`${target}.png`);
    else await resized.clone().jpeg({ quality: job.quality.jpg, mozjpeg: true, progressive: true }).toFile(`${target}.jpg`);
  }
  // Tiny blurred placeholder, inlined by components while the real image loads.
  const lqip = await sharp(buffer).resize({ width: 24 }).blur(1.2).webp({ quality: 40 }).toBuffer();
  console.log(`  ✓ ${job.out}  (lqip: data:image/webp;base64,${lqip.toString('base64').slice(0, 24)}…)`);
}

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function processVideo() {
  const input = src(VIDEO.in);
  if (!existsSync(input)) {
    console.warn(`  ! missing ${VIDEO.in} — envelope will use its static fallback`);
    return;
  }
  if (!hasFfmpeg()) {
    console.warn('  ! ffmpeg not found — video step skipped');
    return;
  }
  const target = out(VIDEO.out);
  ensureDir(target);
  const vf = `${VIDEO.crop},scale=${VIDEO.width}:-2:flags=lanczos`;
  const run = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'inherit' });
  // Retime: show all N source frames at N / duration fps.
  let frames;
  try {
    frames = countFrames(input);
  } catch {
    console.warn('  ! ffprobe not found (it ships with ffmpeg) — video step skipped, existing video kept');
    return;
  }
  const rate = `${frames}/${VIDEO.durationSeconds}`;
  const retime = `setpts=N/(${rate})/TB`;
  // Muted H.264 (universal) — sound is never autoplayed, so the audio track is stripped.
  run(['-i', input, '-vf', `${vf},${retime}`, '-r', rate, '-an', '-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', `${target}.mp4`]);
  // Posters: first frame (closed envelope) and last frame (letter revealed).
  run(['-ss', '0', '-i', input, '-frames:v', '1', '-vf', vf, `${target}-start.png`]);
  run(['-sseof', '-0.1', '-i', input, '-frames:v', '1', '-vf', vf, '-update', '1', `${target}-end.png`]);
  for (const frame of ['start', 'end']) {
    const png = `${target}-${frame}.png`;
    sharp(png).webp({ quality: 78 }).toFile(`${target}-${frame}.webp`);
    sharp(png).jpeg({ quality: 80, mozjpeg: true }).toFile(`${target}-${frame}.jpg`).then(() => {
      execFileSync('rm', ['-f', png]);
    });
  }
  const kb = (f) => `${Math.round(statSync(f).size / 1024)} KB`;
  console.log(`  ✓ ${VIDEO.out}.mp4 ${kb(`${target}.mp4`)}`);
}

console.log('Optimising images…');
const only = process.argv[2];
for (const job of IMAGES) if (!only || job.out.includes(only)) await processImage(job);
console.log('Optimising video…');
if (!only || 'envelope'.includes(only)) processVideo();
console.log('Done.');

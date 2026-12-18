// Photo uploads. Files are kept in memory by multer, checked, and only then written to disk,
// so a request that fails validation never leaves stray files behind.
// Everything goes through save/remove/clearAll, so swapping the disk for S3 later is one file.
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');

const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads'));
const MAX_FILES = 4;
const MAX_BYTES = 8 * 1024 * 1024;

const parse = multer({
  storage: multer.memoryStorage(),
  limits: { files: MAX_FILES, fileSize: MAX_BYTES, fields: 30 }
});

// The browser's Content-Type is just a claim. Look at the first bytes instead,
// and pick the extension ourselves so nothing like "photo.html" can ever be served.
function sniff(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buf.toString('ascii', 0, 4) === 'GIF8') return 'gif';
  return null;
}

// returns an error message, or null if every file is a real image
function check(files) {
  const bad = files.find(f => !sniff(f.buffer));
  return bad ? `"${bad.originalname}" isn't a JPG, PNG, WebP or GIF image.` : null;
}

async function save(file) {
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  const name = `${crypto.randomUUID()}.${sniff(file.buffer)}`;
  await fs.writeFile(path.join(UPLOAD_DIR, name), file.buffer);
  return name;
}

async function remove(name) {
  await fs.rm(path.join(UPLOAD_DIR, path.basename(name)), { force: true });
}

async function clearAll() {
  const names = await fs.readdir(UPLOAD_DIR).catch(() => []);
  await Promise.all(names.filter(n => !n.startsWith('.')).map(remove));
}

// multer throws its own error type for size/count limits; turn those into a friendly 400
function errorHandler(err, req, res, next) {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Each photo must be under 8 MB.'
      : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? `You can add up to ${MAX_FILES} photos.`
      : 'Upload failed.';
    return res.status(400).json({ error: msg });
  }
  next(err);
}

module.exports = { parse, check, save, remove, clearAll, errorHandler, UPLOAD_DIR, MAX_FILES };

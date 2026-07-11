const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const sharp = require('sharp');

const uploadDir = path.join(__dirname, '..', 'uploads');
const avatarDir = path.join(uploadDir, 'avatars');
const coverDir = path.join(uploadDir, 'covers');
const postDir = path.join(uploadDir, 'posts');

[avatarDir, coverDir, postDir].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    if (file.fieldname === 'avatar') {
      cb(null, avatarDir);
    } else if (file.fieldname === 'cover') {
      cb(null, coverDir);
    } else {
      cb(null, postDir);
    }
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, uuidv4() + ext);
  }
});

const fileFilter = (req, file, cb) => {
  const allowed = /jpeg|jpg|png|gif|webp|mp4|webm|pdf/;
  const ext = allowed.test(path.extname(file.originalname).toLowerCase());
  const mime = allowed.test(file.mimetype.split('/')[0]) || allowed.test(file.mimetype);
  if (ext || mime) {
    cb(null, true);
  } else {
    cb(new Error('نوع الملف غير مدعوم'));
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 10 * 1024 * 1024 }
});

const processImage = async (filePath, size = 800) => {
  try {
    const ext = path.extname(filePath);
    const base = filePath.slice(0, -ext.length);
    const outPath = base + '_processed' + ext;
    await sharp(filePath)
      .resize(size, size, { fit: 'cover', withoutEnlargement: true })
      .webp({ quality: 85 })
      .toFile(outPath);
    fs.unlinkSync(filePath);
    const webpPath = base + '.webp';
    if (fs.existsSync(outPath)) {
      fs.renameSync(outPath, webpPath);
    }
    return webpPath;
  } catch (e) {
    return filePath;
  }
};

module.exports = { upload, processImage };
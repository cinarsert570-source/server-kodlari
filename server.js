const express = require('express');
const cors = require('cors');
const fs = require('fs');
const mysql = require('mysql2/promise');
const app = express();

app.use(cors());
app.use(express.json());

const DB_FILE = 'veritabanı.txt';

// Simple in-memory code store for password resets (email -> { code, expires, username })
const resetCodes = {};

// Optional MySQL pool (used if MYSQL_USER env provided)
let pool = null;
// Defaults filled from hosting panel (will be overridden by env vars if set)
const MYSQL_HOST = process.env.MYSQL_HOST || 'sql213.infinityfree.com';
const MYSQL_USER = process.env.MYSQL_USER || 'if0_40776180';
const MYSQL_PASS = process.env.MYSQL_PASS || 'ph0TQM4mDTBhtq';
const MYSQL_DB = process.env.MYSQL_DB || 'if0_40776180_XXX';
const MYSQL_PORT = process.env.MYSQL_PORT ? parseInt(process.env.MYSQL_PORT) : 3306;
const USE_MYSQL = !!MYSQL_USER;

async function initMySQL() {
    if(!USE_MYSQL) return;
    try {
        pool = await mysql.createPool({ host: MYSQL_HOST, user: MYSQL_USER, password: MYSQL_PASS, database: MYSQL_DB, port: MYSQL_PORT, waitForConnections: true, connectionLimit: 10 });
        // Ensure a simple users table exists
        await pool.query(`CREATE TABLE IF NOT EXISTS users (
            id INT AUTO_INCREMENT PRIMARY KEY,
            username VARCHAR(100) UNIQUE,
            email VARCHAR(255) UNIQUE,
            password VARCHAR(255)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
        console.log('MySQL pool created and users table checked.');
    } catch (err) {
        console.error('MySQL init failed, falling back to file DB', err);
        pool = null;
    }
}

initMySQL();

const nodemailer = require('nodemailer');

// Helper: find user line by email
// File-based lookup (legacy)
function findUserByEmailFile(email) {
    if (!fs.existsSync(DB_FILE)) return null;
    const data = fs.readFileSync(DB_FILE, 'utf8').trim();
    if(!data) return null;
    const lines = data.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const parts = lines[i].split(':');
        if (parts[1] === email) return { index: i, line: lines[i], parts };
    }
    return null;
}

// Flexible lookup: use MySQL when available, otherwise file
async function findUserByEmail(email) {
    if (pool) {
        const [rows] = await pool.query('SELECT username, email, password FROM users WHERE email = ? LIMIT 1', [email]);
        if (rows && rows.length) return { parts: [rows[0].username, rows[0].email, rows[0].password], row: rows[0] };
        return null;
    }
    return findUserByEmailFile(email);
}

// Helper: write updated lines back to DB_FILE
function writeLines(lines) {
    fs.writeFileSync(DB_FILE, lines.join('\n') + '\n', 'utf8');
}

// Helper: find user by username (file or mysql)
function findUserByUsernameFile(username) {
    if (!fs.existsSync(DB_FILE)) return null;
    const data = fs.readFileSync(DB_FILE, 'utf8').trim();
    if(!data) return null;
    const lines = data.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const parts = lines[i].split(':');
        if (parts[0] === username) return { index: i, line: lines[i], parts };
    }
    return null;
}

async function findUserByUsername(username) {
    if (pool) {
        const [rows] = await pool.query('SELECT username, email, password FROM users WHERE username = ? LIMIT 1', [username]);
        if (rows && rows.length) return { parts: [rows[0].username, rows[0].email, rows[0].password], row: rows[0] };
        return null;
    }
    return findUserByUsernameFile(username);
}

// KAYIT OLMA
app.post('/api/register', async (req, res) => {
    const { username, email, password } = req.body;
    try {
        if (pool) {
            // Check existing
            const [existing] = await pool.query('SELECT id FROM users WHERE username = ? OR email = ? LIMIT 1', [username, email]);
            if (existing && existing.length) return res.status(400).json({ success: false, message: 'Bu kullanıcı ismi veya email zaten kayıtlı' });
            await pool.query('INSERT INTO users (username, email, password) VALUES (?, ?, ?)', [username, email, password]);
            return res.status(200).json({ success: true, message: 'Kayıt Başarılı!' });
        }

        if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, '');
        const data = fs.readFileSync(DB_FILE, 'utf8');
        const satirlar = data.split('\n');
        const varMi = satirlar.some(s => s.split(':')[0] === username || s.split(':')[1] === email);
        if (varMi) return res.status(400).json({ success: false, message: "Bu kullanıcı ismi kullanılıyor" });
        fs.appendFileSync(DB_FILE, `${username}:${email}:${password}\n`);
        return res.status(200).json({ success: true, message: "Kayıt Başarılı!" });
    } catch (err) {
        console.error('register error', err);
        return res.status(500).json({ success: false, message: 'Sunucu hatası' });
    }
});

// GİRİŞ YAPMA
app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;
    try {
        if (pool) {
            const [rows] = await pool.query('SELECT password FROM users WHERE username = ? LIMIT 1', [username]);
            if (rows && rows.length && rows[0].password === password) return res.status(200).json({ success: true, message: 'Giriş Başarılı!' });
            return res.status(401).json({ success: false, message: 'Hatalı bilgiler!' });
        }

        if (!fs.existsSync(DB_FILE)) return res.status(404).json({ success: false, message: "Kullanıcı bulunamadı!" });
        const data = fs.readFileSync(DB_FILE, 'utf8');
        const satirlar = data.split('\n');
        const kullanici = satirlar.find(s => {
            const [u, e, p] = s.split(':');
            return u === username && p === password;
        });

        if (kullanici) return res.status(200).json({ success: true, message: "Giriş Başarılı!" });
        return res.status(401).json({ success: false, message: "Hatalı bilgiler!" });
    } catch (err) {
        console.error('login error', err);
        return res.status(500).json({ success: false, message: 'Sunucu hatası' });
    }
});

// ADMIN PANEL API ENDPOINTS
app.get('/api/admin/check', async (req, res) => {
    const { username } = req.query;
    if (!username) return res.status(400).json({ success: false, message: "Kullanıcı adı gerekli!" });
    try {
        if (pool) {
            const [rows] = await pool.query('SELECT username FROM users WHERE username = ? LIMIT 1', [username]);
            if (!rows || rows.length === 0) return res.status(404).json({ success: false, message: 'Kullanıcı bulunamadı' });
            return res.status(200).json({ success: true, rank: 'uye', status: 'aktif' });
        }

        if (!fs.existsSync(DB_FILE)) return res.status(404).json({ success: false, message: 'DB yok' });
        const data = fs.readFileSync(DB_FILE, 'utf8').trim();
        const lines = data.split('\n');
        const found = lines.find(l => l.split(':')[0] === username);
        if (!found) return res.status(404).json({ success: false, message: 'Kullanıcı bulunamadı' });
        return res.status(200).json({ success: true, rank: 'uye', status: 'aktif' });
    } catch (err) {
        console.error('admin.check error', err);
        return res.status(500).json({ success: false, message: 'Sunucu hatası' });
    }
});

// Send reset code to email
app.post('/api/send-reset-code', async (req, res) => {
    const { email } = req.body;
    if (!email) return res.status(400).json({ success: false, message: 'Email gerekli' });
    try {
        const user = await findUserByEmail(email);
        if (!user) return res.status(404).json({ success: false, message: 'Email kayıtlı değil' });

        const code = Math.floor(100000 + Math.random() * 900000).toString();
        resetCodes[email] = { code, expires: Date.now() + 10 * 60 * 1000, username: user.parts[0] };

    // Try to send email using environment-configured SMTP (Gmail app password or similar)
        const mailUser = process.env.MAIL_USER;
        const mailPass = process.env.MAIL_PASS;
    if (mailUser && mailPass) {
        try {
            const transporter = nodemailer.createTransport({
                service: 'gmail',
                auth: { user: mailUser, pass: mailPass }
            });
            await transporter.sendMail({
                from: mailUser,
                to: email,
                subject: 'CrackerTr - Şifre Sıfırlama Kodu',
                text: `Şifre sıfırlama kodunuz: ${code} (10 dakika geçerli)`
            });
            return res.status(200).json({ success: true, message: 'Kod gönderildi' });
        } catch (err) {
            console.error('Email gönderilemedi', err);
            // fallback to returning code in response (dev)
            return res.status(200).json({ success: true, message: 'Test modu: Kod oluşturuldu', code });
        }
    }

    // If no SMTP configured, return code for development/testing
    console.log('MAIL_* env vars not set - returning code in response for dev');
    return res.status(200).json({ success: true, message: 'Test modu: Kod oluşturuldu', code });
    } catch (err) {
        console.error('send-reset-code error', err);
        return res.status(500).json({ success: false, message: 'Sunucu hatası' });
    }
});

// Verify code and update password/username in veritabanı.txt
app.post('/api/verify-reset', async (req, res) => {
    const { email, code, newPassword, newUsername } = req.body;
    if (!email || !code) return res.status(400).json({ success: false, message: 'Eksik parametre' });
    const rec = resetCodes[email];
    if (!rec) return res.status(400).json({ success: false, message: 'Kod bulunamadı veya süresi doldu' });
    if (rec.expires < Date.now()) { delete resetCodes[email]; return res.status(400).json({ success: false, message: 'Kod süresi doldu' }); }
    if (rec.code !== code) return res.status(400).json({ success: false, message: 'Kod geçersiz' });

    try {
        const user = await findUserByEmail(email);
        if (!user) return res.status(404).json({ success: false, message: 'Kullanıcı bulunamadı' });
        const parts = user.parts; // [username, email, password]
        const updatedUsername = newUsername && newUsername.trim() ? newUsername.trim() : parts[0];
        const updatedPassword = newPassword && newPassword.trim() ? newPassword.trim() : parts[2];

        if (pool) {
            await pool.query('UPDATE users SET username = ?, password = ? WHERE email = ?', [updatedUsername, updatedPassword, email]);
        } else {
            const file = fs.readFileSync(DB_FILE, 'utf8').trim();
            const lines = file.split('\n');
            lines[user.index] = `${updatedUsername}:${email}:${updatedPassword}`;
            writeLines(lines);
        }

        delete resetCodes[email];
        return res.status(200).json({ success: true, message: 'Hesap güncellendi' });
    } catch (err) {
        console.error('verify-reset error', err);
        return res.status(500).json({ success: false, message: 'Sunucu hatası' });
    }
});

app.listen(5000, () => console.log("Sunucu 5000 portunda hazır!"));
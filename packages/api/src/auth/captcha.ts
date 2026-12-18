import sharp from 'sharp';
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';

// Stroke paths in a 12 × 20 coordinate space keep rendering independent of installed fonts.
const glyphs: Record<string, string> = {
  2: 'M1 5 Q1 0 6 0 Q12 0 12 5 Q12 9 7 12 L0 20 H12',
  3: 'M0 0 H11 L6 8 Q12 8 12 14 Q12 20 6 20 Q2 20 0 17',
  4: 'M9 20 V0 L0 13 H12',
  5: 'M12 0 H1 V9 H6 Q12 9 12 14 Q12 20 6 20 Q2 20 0 17',
  6: 'M11 2 Q4 -3 1 6 Q-2 20 6 20 Q12 20 12 14 Q12 8 6 8 Q2 8 1 12',
  7: 'M0 0 H12 L4 20',
  8: 'M6 9 C-2 9 -2 0 6 0 C14 0 14 9 6 9 C-3 9 -3 20 6 20 C15 20 15 9 6 9',
  9: 'M1 18 Q8 23 11 14 Q14 0 6 0 Q0 0 0 6 Q0 12 6 12 Q10 12 11 8',
  A: 'M0 20 L6 0 L12 20 M2 13 H10',
  B: 'M0 20 V0 H6 C14 0 14 9 6 9 H0 M6 9 C14 9 14 20 6 20 H0',
  C: 'M12 3 Q9 0 6 0 Q0 0 0 10 Q0 20 6 20 Q9 20 12 17',
  D: 'M0 0 V20 H4 Q12 20 12 10 Q12 0 4 0 Z',
  E: 'M12 0 H0 V20 H12 M0 9 H9',
  F: 'M0 20 V0 H12 M0 9 H9',
  G: 'M12 3 Q9 0 6 0 Q0 0 0 10 Q0 20 6 20 H12 V11 H7',
  H: 'M0 0 V20 M12 0 V20 M0 10 H12',
  J: 'M12 0 V14 Q12 20 6 20 Q0 20 0 15',
  K: 'M0 0 V20 M12 0 L0 11 M4 8 L12 20',
  L: 'M0 0 V20 H12',
  M: 'M0 20 V0 L6 12 L12 0 V20',
  N: 'M0 20 V0 L12 20 V0',
  P: 'M0 20 V0 H6 Q12 0 12 5 Q12 11 6 11 H0',
  Q: 'M6 0 C14 0 14 20 6 20 C-2 20 -2 0 6 0 M7 14 L13 21',
  R: 'M0 20 V0 H6 Q12 0 12 5 Q12 11 6 11 H0 M6 11 L12 20',
  S: 'M12 2 Q9 0 6 0 Q0 0 0 5 Q0 8 6 10 Q12 12 12 15 Q12 20 6 20 Q3 20 0 18',
  T: 'M0 0 H12 M6 0 V20',
  U: 'M0 0 V13 Q0 20 6 20 Q12 20 12 13 V0',
  V: 'M0 0 L6 20 L12 0',
  W: 'M0 0 L2 20 L6 9 L10 20 L12 0',
  X: 'M0 0 L12 20 M12 0 L0 20',
  Y: 'M0 0 L6 10 L12 0 M6 10 V20',
  Z: 'M0 0 H12 L0 20 H12',
};
const alphabet = Object.keys(glyphs).join('');
const length = 5;
const ttlMs = 3 * 60 * 1000;
const idPattern = /^[a-f0-9]{32}$/;
const answerPattern = new RegExp(`^[${alphabet}]{${length}}$`);

export const loginCaptchaEnabled = (): boolean => process.env.LOGIN_CAPTCHA_ENABLED !== 'false';

function digestAnswer(id: string, answer: string): Buffer {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is required for login CAPTCHA');
  }
  return createHmac('sha256', secret).update(`login-captcha:${id}:${answer}`).digest();
}

async function renderCaptcha(answer: string): Promise<string> {
  const characters = Array.from(answer, (character, index) => {
    const x = 14 + index * 26 + randomInt(-2, 3);
    const y = randomInt(11, 16);
    return `<path d="${glyphs[character]}" transform="translate(${x} ${y}) rotate(${randomInt(-18, 19)} 6 10) scale(1.1)"/>`;
  }).join('');
  const lines = Array.from({ length: 4 }, () => {
    const start = randomInt(4, 46);
    const end = randomInt(4, 46);
    return `<path d="M0 ${start} Q70 ${randomInt(0, 50)} 144 ${end}"/>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="48">
    <rect width="144" height="48" fill="#edf1fa"/>
    <g fill="none" stroke="#253456" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${characters}</g>
    <g fill="none" stroke="#5e7399" stroke-opacity=".55">${lines}</g>
  </svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}

interface LoginCaptchaStore {
  saveLoginCaptcha: (challenge: { _id: string; digest: string; expiresAt: Date }) => Promise<void>;
  consumeLoginCaptcha: (id: string, now: Date) => Promise<string | undefined>;
}

export function createLoginCaptchaHandlers(store: LoginCaptchaStore): {
  issueLoginCaptcha: RequestHandler;
  requireLoginCaptcha: RequestHandler;
} {
  const issueLoginCaptcha: RequestHandler = async (_req, res, next) => {
    if (!loginCaptchaEnabled()) {
      res.sendStatus(404);
      return;
    }
    try {
      const id = randomBytes(16).toString('hex');
      const answer = Array.from({ length }, () => alphabet[randomInt(alphabet.length)]).join('');
      const image = await renderCaptcha(answer);
      await store.saveLoginCaptcha({
        _id: id,
        digest: digestAnswer(id, answer).toString('hex'),
        expiresAt: new Date(Date.now() + ttlMs),
      });
      res.set('Cache-Control', 'no-store').json({ id, image });
    } catch (error) {
      return next(error);
    }
  };

  const requireLoginCaptcha: RequestHandler = async (req, res, next) => {
    if (!loginCaptchaEnabled()) {
      return next();
    }
    try {
      const { captchaId, captchaCode } = req.body ?? {};
      if (typeof captchaId === 'string' && idPattern.test(captchaId)) {
        const storedDigest = await store.consumeLoginCaptcha(captchaId, new Date());
        const answer = typeof captchaCode === 'string' ? captchaCode.trim().toUpperCase() : '';
        if (
          storedDigest &&
          answerPattern.test(answer) &&
          timingSafeEqual(Buffer.from(storedDigest, 'hex'), digestAnswer(captchaId, answer))
        ) {
          return next();
        }
      }
      res.status(400).json({
        code: 'LOGIN_CAPTCHA_INVALID',
        message: 'Enter a valid login verification code.',
      });
    } catch (error) {
      return next(error);
    }
  };

  return { issueLoginCaptcha, requireLoginCaptcha };
}

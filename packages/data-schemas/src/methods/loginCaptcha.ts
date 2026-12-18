import { Schema } from 'mongoose';
import type { Model } from 'mongoose';

interface LoginCaptcha {
  _id: string;
  digest: string;
  expiresAt: Date;
}

const schema = new Schema<LoginCaptcha>({
  _id: { type: String, required: true },
  digest: { type: String, required: true },
  expiresAt: { type: Date, required: true },
});
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

interface LoginCaptchaMethods {
  saveLoginCaptcha: (challenge: LoginCaptcha) => Promise<void>;
  consumeLoginCaptcha: (id: string, now: Date) => Promise<string | undefined>;
}

export function createLoginCaptchaMethods(
  mongoose: typeof import('mongoose'),
): LoginCaptchaMethods {
  const Captcha: Model<LoginCaptcha> =
    mongoose.models.LoginCaptcha ?? mongoose.model<LoginCaptcha>('LoginCaptcha', schema);
  let indexes: Promise<void> | undefined;

  async function saveLoginCaptcha(challenge: LoginCaptcha): Promise<void> {
    await (indexes ??= Captcha.createIndexes().catch((error: Error) => {
      indexes = undefined;
      throw error;
    }));
    await Captcha.create(challenge);
  }

  async function consumeLoginCaptcha(id: string, now: Date): Promise<string | undefined> {
    const challenge = await Captcha.findOneAndDelete({
      _id: id,
      expiresAt: { $gt: now },
    }).lean();
    return challenge?.digest;
  }

  return { saveLoginCaptcha, consumeLoginCaptcha };
}

const { rateLimit } = require('express-rate-limit');
const { createLoginCaptchaHandlers, limiterCache } = require('@lorehelm/api');
const { saveLoginCaptcha, consumeLoginCaptcha } = require('~/models');

const captchaLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  store: limiterCache('login_captcha_limiter'),
});

module.exports = {
  captchaLimiter,
  ...createLoginCaptchaHandlers({ saveLoginCaptcha, consumeLoginCaptcha }),
};

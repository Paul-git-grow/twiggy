import 'dotenv/config';

const required = (name) => {
  const v = process.env[name];
  if (!v && process.env.NODE_ENV !== 'test') {
    throw new Error(`Missing required env var ${name}. Copy .env.example to .env and fill it in.`);
  }
  return v;
};

export const config = {
  port: Number(process.env.PORT || 4000),
  mongoUri: required('MONGODB_URI'),
  jwtSecret: required('JWT_SECRET') || 'test-secret',
  userTokenTtl: process.env.USER_TOKEN_TTL || '7d',
  simSecondsPerMinute: Number(process.env.SIM_SECONDS_PER_MINUTE || 3),
  evalTokenTtl: process.env.EVAL_TOKEN_TTL || '30d',
};

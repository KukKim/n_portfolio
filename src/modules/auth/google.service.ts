import crypto from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { AuthError } from "./auth.error.ts";
import { findOrCreateGoogleUser, updateUserSignin } from "./auth.repository.ts";

const googleClient = new OAuth2Client();

async function verifyGoogleIdToken(idToken: string) {
  const audience = process.env.GOOGLE_WEB_CLIENT_ID?.trim();

  if (!audience) {
    throw new AuthError(
      500,
      "GOOGLE_SIGNIN_NOT_CONFIGURED",
      "서버의 Google 로그인 설정을 확인해주세요.",
    );
  }

  const ticket = await googleClient
    .verifyIdToken({ idToken, audience })
    .catch(() => {
      throw new AuthError(
        401,
        "GOOGLE_TOKEN_REJECTED",
        "Google 인증 정보를 확인하지 못했습니다. 다시 로그인해주세요.",
      );
    });

  const profile = ticket.getPayload();

  if (typeof profile?.sub !== "string" || profile.sub.length === 0) {
    throw new AuthError(
      401,
      "GOOGLE_USER_ID_MISSING",
      "Google 계정 식별자를 확인하지 못했습니다.",
    );
  }

  return {
    subject: profile.sub,
    name: typeof profile.name === "string" ? profile.name : null,
    imgUri: typeof profile.picture === "string" ? profile.picture : null,
  };
}

export async function signinWithGoogle(idToken: string) {
  const profile = await verifyGoogleIdToken(idToken);
  const user = await findOrCreateGoogleUser(profile);

  const token = crypto.randomBytes(32).toString("hex");
  const loginDate = new Date();
  const expireDate = new Date(loginDate);
  expireDate.setDate(expireDate.getDate() + 100);

  await updateUserSignin(loginDate, token, expireDate, user.id);

  return {
    id: String(user.id),
    accountType: user.account_type,
    name: user.name,
    email: user.email,
    imgUri: user.image_uri,
    token,
    loginDate,
  };
}

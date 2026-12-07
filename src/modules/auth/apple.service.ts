import crypto from "node:crypto";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import { AuthError } from "./auth.error.ts";
import { findOrCreateAppleUser, updateUserSignin } from "./auth.repository.ts";
import { consumeOAuthChallenge } from "./challenge.service.ts";

const appleKeys = createRemoteJWKSet(
  new URL("https://appleid.apple.com/auth/keys"),
  { timeoutDuration: 5_000 },
);

function rejectedAppleToken() {
  return new AuthError(
    401,
    "APPLE_TOKEN_REJECTED",
    "Apple 인증 정보를 확인하지 못했습니다.",
  );
}

async function verifyAppleIdentityToken(identityToken: string) {
  const audience = process.env.APPLE_CLIENT_ID?.trim();
  if (!audience) {
    throw new AuthError(
      500,
      "APPLE_SIGNIN_NOT_CONFIGURED",
      "서버의 Apple 로그인 설정을 확인해주세요.",
    );
  }

  try {
    const { payload } = await jwtVerify(identityToken, appleKeys, {
      algorithms: ["RS256"],
      issuer: "https://appleid.apple.com",
      audience,
      requiredClaims: ["sub", "exp", "nonce"],
    });

    if (
      typeof payload.sub !== "string" ||
      payload.sub.length === 0 ||
      typeof payload.nonce !== "string" ||
      !/^[a-f0-9]{64}$/.test(payload.nonce)
    ) {
      throw rejectedAppleToken();
    }

    return { subject: payload.sub, nonce: payload.nonce };
  } catch (error) {
    if (error instanceof AuthError) throw error;

    if (error instanceof errors.JWKSTimeout) {
      throw new AuthError(
        504,
        "APPLE_KEY_TIMEOUT",
        "Apple 인증 키 조회 시간이 초과되었습니다.",
      );
    }

    if (
      error instanceof errors.JWTExpired ||
      error instanceof errors.JWTClaimValidationFailed ||
      error instanceof errors.JWTInvalid ||
      error instanceof errors.JWSInvalid ||
      error instanceof errors.JWSSignatureVerificationFailed ||
      error instanceof errors.JOSEAlgNotAllowed ||
      error instanceof errors.JWKSNoMatchingKey
    ) {
      throw rejectedAppleToken();
    }

    throw new AuthError(
      502,
      "APPLE_KEY_UNAVAILABLE",
      "Apple 인증 키를 확인하지 못했습니다.",
    );
  }
}

export async function signinWithApple(
  challengeId: string,
  identityToken: string,
) {
  const { subject, nonce } = await verifyAppleIdentityToken(identityToken);

  if (!(await consumeOAuthChallenge("apple", challengeId, nonce))) {
    throw new AuthError(
      401,
      "APPLE_CHALLENGE_REJECTED",
      "Apple 로그인 요청이 만료되었거나 이미 사용되었습니다. 다시 로그인해주세요.",
    );
  }

  const user = await findOrCreateAppleUser(subject);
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

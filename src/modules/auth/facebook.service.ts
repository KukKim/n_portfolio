import crypto from "node:crypto";
import type { ResultSetHeader } from "mysql2";
import { connection } from "../../infra/database.ts";
import { AuthError } from "./auth.error.ts";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import { getFacebookConfig } from "../../config/env.ts";
import {
  findOrCreateFacebookUser,
  updateUserSignin,
} from "./auth.repository.ts";
import { hashNonce, consumeOAuthChallenge } from "./challenge.service.ts";

type FacebookDebugResponse = {
  data?: {
    is_valid?: boolean;
    app_id?: string;
    type?: string;
    user_id?: string;
    expires_at?: number;
    data_access_expires_at?: number;
  };
};

type FacebookMeResponse = {
  id?: string;
  name?: string;
  picture?: { data?: { url?: string } };
};

// export async function createFacebookChallenge() {
//   const challengeId = crypto.randomBytes(32).toString("hex");
//   const nonce = crypto.randomBytes(32).toString("hex");

//   // 유효 시간은 5분
//   await connection.execute(
//     `
//     INSERT INTO oauth_login_challenge
//       (id, nonce_hash, expires_at)
//     VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 5 MINUTE))
//     `,
//     [challengeId, hashNonce(nonce)],
//   );

//   return { challengeId, nonce };
// }

// export async function consumeFacebookChallenge(
//   challengeId: string,
//   nonce: string,
// ) {
//   const [result] = await connection.execute<ResultSetHeader>(
//     `
//     DELETE FROM oauth_login_challenge
//     WHERE id = ?
//       AND nonce_hash = ?
//       AND expires_at > NOW()
//     `,
//     [challengeId, hashNonce(nonce)],
//   );

//   if (result.affectedRows !== 1) {
//     throw new AuthError(
//       401,
//       "FACEBOOK_CHALLENGE_REJECTED",
//       "인증 요청이 만료되었거나 이미 사용되었습니다. 다시 로그인해주세요.",
//     );
//   }
// }

const facebookJwks = createRemoteJWKSet(
  new URL("https://limited.facebook.com/.well-known/oauth/openid/jwks/"),
  { timeoutDuration: 5_000 },
);

export async function verifyFacebookLimitedLogin(
  challengeId: string,
  authenticationToken: string,
) {
  const { appId } = getFacebookConfig();

  const { payload } = await jwtVerify(authenticationToken, facebookJwks, {
    algorithms: ["RS256"],
    issuer: "https://www.facebook.com",
    audience: appId,
    requiredClaims: ["sub", "exp", "nonce"],
  }).catch((error: unknown) => {
    if (error instanceof errors.JWKSTimeout) {
      throw new AuthError(
        504,
        "FACEBOOK_KEY_TIMEOUT",
        "Facebook 인증 키를 가져오는 데 시간이 초과되었습니다.",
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
      throw new AuthError(
        401,
        "FACEBOOK_TOKEN_REJECTED",
        "Facebook 인증 정보가 유효하지 않습니다. 다시 로그인해주세요.",
      );
    }

    throw new AuthError(
      502,
      "FACEBOOK_KEY_UNAVAILABLE",
      "Facebook 인증 키를 확인하지 못했습니다.",
    );
  });

  if (
    typeof payload.sub !== "string" ||
    payload.sub.length === 0 ||
    typeof payload.nonce !== "string" ||
    !/^[a-f0-9]{64}$/.test(payload.nonce)
  ) {
    throw new AuthError(
      401,
      "FACEBOOK_TOKEN_REJECTED",
      "Facebook 인증 정보가 유효하지 않습니다. 다시 로그인해주세요.",
    );
  }

  if (!(await consumeOAuthChallenge("facebook", challengeId, payload.nonce))) {
    throw new AuthError(
      401,
      "FACEBOOK_CHALLENGE_REJECTED",
      "Facebook 로그인 요청이 만료되었거나 이미 사용되었습니다. 다시 로그인해주세요.",
    );
  }

  return {
    subject: payload.sub,
    name: typeof payload.name === "string" ? payload.name : null,
    imgUri: typeof payload.picture === "string" ? payload.picture : null,
  };
}
type VerifiedFacebookProfile = {
  subject: string;
  name: string | null;
  imgUri: string | null;
};

async function issueFacebookSession(profile: VerifiedFacebookProfile) {
  const user = await findOrCreateFacebookUser(profile);

  const token = crypto.randomBytes(32).toString("hex");
  const loginDate = new Date();
  const expireDate = new Date(loginDate);
  expireDate.setDate(expireDate.getDate() + 100);

  await updateUserSignin(loginDate, token, expireDate, user.id);

  return {
    id: user.id,
    accountType: user.account_type,
    name: user.name,
    email: user.email,
    imgUri: user.image_uri,
    token,
    loginDate,
  };
}

export async function signinWithFacebookLimited(params: {
  challengeId: string;
  authenticationToken: string;
}) {
  const profile = await verifyFacebookLimitedLogin(
    params.challengeId,
    params.authenticationToken,
  );

  return issueFacebookSession(profile);
}

export async function signinWithFacebookAccess(accessToken: string) {
  const profile = await verifyFacebookAccessToken(accessToken);
  return issueFacebookSession(profile);
}
function invalidFacebookAccessToken() {
  return new AuthError(
    401,
    "FACEBOOK_TOKEN_REJECTED",
    "Facebook 로그인 정보가 유효하지 않습니다. 다시 로그인해주세요.",
  );
}

async function fetchFacebookGraph<T>(
  url: URL,
  bearerToken: string,
  usesUserToken: boolean,
): Promise<T> {
  let response: Response;

  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${bearerToken}` },
      signal: AbortSignal.timeout(5_000),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new AuthError(
        504,
        "FACEBOOK_TIMEOUT",
        "Facebook 응답 시간이 초과되었습니다.",
      );
    }

    throw new AuthError(
      502,
      "FACEBOOK_UNAVAILABLE",
      "Facebook에 연결하지 못했습니다.",
    );
  }

  const body: unknown = await response.json().catch(() => null);

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new AuthError(
      502,
      "FACEBOOK_GRAPH_ERROR",
      "Facebook 응답을 읽지 못했습니다.",
    );
  }

  const { error } = body as { error?: { code?: number } };

  if (usesUserToken && (response.status === 401 || error?.code === 190)) {
    throw invalidFacebookAccessToken();
  }

  if (!response.ok || error) {
    throw new AuthError(
      502,
      "FACEBOOK_GRAPH_ERROR",
      "Facebook 정보를 조회하지 못했습니다.",
    );
  }

  return body as T;
}

async function verifyFacebookAccessToken(accessToken: string) {
  const { appId, appSecret, graphVersion } = getFacebookConfig();
  const baseUrl = `https://graph.facebook.com/${graphVersion}`;

  const debugUrl = new URL(`${baseUrl}/debug_token`);
  debugUrl.searchParams.set("input_token", accessToken);

  const { data } = await fetchFacebookGraph<FacebookDebugResponse>(
    debugUrl,
    `${appId}|${appSecret}`,
    false,
  );

  const now = Math.floor(Date.now() / 1000);

  if (
    data?.is_valid !== true ||
    data.app_id !== appId ||
    data.type !== "USER" ||
    typeof data.user_id !== "string" ||
    data.user_id.length === 0 ||
    (typeof data.expires_at === "number" &&
      data.expires_at > 0 &&
      data.expires_at <= now) ||
    (typeof data.data_access_expires_at === "number" &&
      data.data_access_expires_at > 0 &&
      data.data_access_expires_at <= now)
  ) {
    throw invalidFacebookAccessToken();
  }

  const meUrl = new URL(`${baseUrl}/me`);
  meUrl.searchParams.set("fields", "id,name,picture");

  const profile = await fetchFacebookGraph<FacebookMeResponse>(
    meUrl,
    accessToken,
    true,
  );

  if (profile.id !== data.user_id) {
    throw invalidFacebookAccessToken();
  }

  const pictureUrl = profile.picture?.data?.url;

  return {
    subject: data.user_id,
    name: typeof profile.name === "string" ? profile.name : null,
    imgUri: typeof pictureUrl === "string" ? pictureUrl : null,
  };
}

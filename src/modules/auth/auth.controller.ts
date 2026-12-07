import type { Request, Response } from "express";
import * as authService from "./auth.service.ts";
import { signinWithGithub } from "./github.service.ts";
import {
  signinWithFacebookLimited,
  signinWithFacebookAccess,
} from "./facebook.service.ts";
import { signinWithApple } from "./apple.service.ts";
import { signinWithGoogle } from "./google.service.ts";
import { AuthError } from "./auth.error.ts";
import { createOAuthChallenge } from "./challenge.service.ts";

export async function check(req: Request, res: Response) {
  const { token } = req.body;
  if (!token) {
    return res.status(401).json({
      success: false,
      code: "TOKEN_REQUIRED",
      message: "Token is required",
    });
  }
  try {
    const result = await authService.verifyToken(token);

    if (result.status === "INVALID_TOKEN") {
      return res.status(401).json({
        success: false,
        code: "INVALID_TOKEN",
        message: "Invalid token",
      });
    }

    if (result.status === "TOKEN_EXPIRED") {
      return res.status(401).json({
        success: false,
        code: "TOKEN_EXPIRED",
        message: "Token has expired. Please sign in again.",
      });
    }

    const user = result.user;

    return res.status(200).json({
      success: true,
      message: "Token is valid",
      data: {
        id: user.id,
        // name: user.name,
        // email: user.email,
        // imgUri: user.image_uri,
        // token: user.token,
        // loginDate: user.login_at,
        // expireDate: user.expires_at,
      },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({
      success: false,
      code: "SERVER_ERROR",
      message: "Something went wrong",
    });
  }
}

export async function signin(req: Request, res: Response) {
  const { email, password } = req.query;
  try {
    const signedInUser = await authService.signin(email, password);

    if (signedInUser === null) {
      return res.status(401).json({
        success: false,
        code: "INVALID_CREDENTIALS",
        message: "Invalid email or password",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Signin successful",
      data: {
        id: signedInUser.id,
        name: signedInUser.name,
        imgUri: signedInUser.imgUri,
        token: signedInUser.token,
        loginDate: signedInUser.loginDate,
      },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({
      success: false,
      code: "SERVER_ERROR",
      message: "Something went wrong",
    });
  }
}

function isCredential(value: unknown, maxLength = 16_384): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    !/\s/.test(value)
  );
}

function isChallengeId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function invalidSignin(res: Response, code: string, message: string) {
  return res.status(400).json({ success: false, code, message });
}

export async function socialSignin(req: Request, res: Response) {
  const body = req.body ?? {};

  try {
    switch (body.provider) {
      case "github": {
        const { code, codeVerifier } = body;

        if (
          !isCredential(code, 512) ||
          typeof codeVerifier !== "string" ||
          !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)
        ) {
          return invalidSignin(
            res,
            "INVALID_SOCIAL_SIGNIN_REQUEST",
            "소셜 로그인 요청이 올바르지 않습니다.",
          );
        }

        const user = await signinWithGithub({ code, codeVerifier });
        return res.status(200).json({
          success: true,
          message: "SocialSignin successful",
          data: user,
        });
      }

      case "facebook": {
        const { tokenType, accessToken, challengeId, authenticationToken } =
          body;

        if (tokenType === "access" && isCredential(accessToken)) {
          const user = await signinWithFacebookAccess(accessToken);
          return res.status(200).json({ success: true, data: user });
        }

        if (
          tokenType === "limited" &&
          isChallengeId(challengeId) &&
          isCredential(authenticationToken)
        ) {
          const user = await signinWithFacebookLimited({
            challengeId,
            authenticationToken,
          });
          return res.status(200).json({ success: true, data: user });
        }

        return invalidSignin(
          res,
          "INVALID_FACEBOOK_SIGNIN_REQUEST",
          "Facebook 로그인 요청이 올바르지 않습니다.",
        );
      }

      case "google": {
        const { idToken } = body;

        if (!isCredential(idToken)) {
          return invalidSignin(
            res,
            "GOOGLE_ID_TOKEN_REQUIRED",
            "유효한 형식의 Google ID Token이 필요합니다.",
          );
        }

        const user = await signinWithGoogle(idToken);
        return res.status(200).json({ success: true, data: user });
      }

      case "apple": {
        const { challengeId, identityToken } = body;

        if (!isChallengeId(challengeId) || !isCredential(identityToken)) {
          return invalidSignin(
            res,
            "INVALID_APPLE_SIGNIN_REQUEST",
            "Apple 로그인 요청이 올바르지 않습니다.",
          );
        }

        const user = await signinWithApple(challengeId, identityToken);
        return res.status(200).json({ success: true, data: user });
      }

      default:
        return invalidSignin(res, "INVALID_PROVIDER", "Invalid provider");
    }
  } catch (error) {
    if (error instanceof AuthError) {
      return res.status(error.status).json({
        success: false,
        code: error.code,
        message: error.message,
      });
    }

    console.error("Social signin failed", {
      name: error instanceof Error ? error.name : "UnknownError",
    });

    return res.status(500).json({
      success: false,
      code: "SERVER_ERROR",
      message: "Something went wrong",
    });
  }
}

export async function signup(req: Request, res: Response) {
  const { name, email, imgUri, password, accountType } = req.body;
  try {
    const createdUser = await authService.signup({
      name,
      email,
      imgUri,
      password,
      accountType,
    });

    return res.status(201).json({
      success: true,
      message: "Signup successful",
      data: {
        id: createdUser.id,
        token: createdUser.token,
        name: createdUser.name,
        email: createdUser.email,
        imgUri: createdUser.imgUri,
      },
    });
  } catch (err) {
    console.error(err);
    if ((err as { code?: string }).code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        success: false,
        code: "EMAIL_DUPLICATED",
        message: "This email is already in use",
      });
    }
    return res.status(500).json({
      success: false,
      code: "SERVER_ERROR",
      message: "Something went wrong",
    });
  }
}

export async function challenge(req: Request, res: Response) {
  const { provider } = req.body;

  if (provider !== "facebook" && provider !== "apple") {
    return res.status(400).json({
      success: false,
      code: "INVALID_CHALLENGE_PROVIDER",
      message: "지원하지 않는 로그인 공급자입니다.",
    });
  }

  try {
    const data = await createOAuthChallenge(provider);

    return res
      .set("Cache-Control", "no-store")
      .status(201)
      .json({ success: true, data });
  } catch {
    return res.status(500).json({
      success: false,
      code: "FACEBOOK_CHALLENGE_CREATION_FAILED",
      message: "Facebook 로그인을 준비하지 못했습니다.",
    });
  }
}

import type { Request, Response } from "express";
import * as authService from "./auth.service.ts";
import { signinWithGithub } from "./github.service.ts";
import {
  createFacebookChallenge,
  signinWithFacebookLimited,
  signinWithFacebookAccess,
} from "./facebook.service.ts";
import { signinWithGoogle } from "./google.service.ts";
import { AuthError } from "./auth.error.ts";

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

export async function socialSignin(req: Request, res: Response) {
  const { code, codeVerifier, provider } = req.body;
  try {
    // if (typeof code !== "string" || code.length === 0 || code.length > 512) {
    //   console.log("Invalid code: ", code);
    //   return res.status(400).json({
    //     success: false,
    //     code: "INVALID_SOCIAL_SIGNIN_REQUEST",
    //     message: "소셜 로그인 요청이 올바르지 않습니다.",
    //   });
    // }
    console.log("provider: ", provider);
    if (provider === "github") {
      if (
        typeof codeVerifier !== "string" ||
        !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)
      ) {
        return res.status(400).json({
          success: false,
          code: "INVALID_SOCIAL_SIGNIN_REQUEST",
          message: "소셜 로그인 요청이 올바르지 않습니다.",
        });
      }
      const user = await signinWithGithub({
        code,
        codeVerifier,
      });

      return res.status(200).json({
        success: true,
        message: "SocialSignin successful",
        data: user,
      });
    } else if (provider === "facebook") {
      const { tokenType, challengeId, authenticationToken, accessToken } =
        req.body;

      if (tokenType === "access") {
        const user = await signinWithFacebookAccess(accessToken);

        return res.status(200).json({ success: true, data: user });
      } else if (req.body.tokenType === "limited") {
        const user = await signinWithFacebookLimited({
          challengeId,
          authenticationToken,
        });

        return res.status(200).json({
          success: true,
          data: user,
        });
      }
    } else if (provider === "google") {
      const { idToken } = req.body;

      if (
        typeof idToken !== "string" ||
        idToken.length === 0 ||
        idToken.length > 16_384 ||
        /\s/.test(idToken)
      ) {
        return res.status(400).json({
          success: false,
          code: "GOOGLE_ID_TOKEN_REQUIRED",
          message: "유효한 형식의 Google ID Token이 필요합니다.",
        });
      }

      const user = await signinWithGoogle(idToken);

      return res.status(200).json({
        success: true,
        data: user,
      });
    } else {
      return res.status(400).json({
        success: false,
        code: "INVALID_PROVIDER",
        message: "Invalid provider",
      });
    }
  } catch (err) {
    if (err instanceof AuthError) {
      return res.status(err.status).json({
        success: false,
        code: err.code,
        message: err.message,
      });
    }

    console.error(err);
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

export async function facebookChallenge(_req: Request, res: Response) {
  try {
    console.log("facebookChallenge called");
    const data = await createFacebookChallenge();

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

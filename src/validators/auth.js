import { z } from "zod";

// A short list of passwords that satisfy the length rule but are famously weak.
const COMMON = new Set(["password123", "1234567890", "qwertyuiop", "password1234", "iloveyou123", "welcome1234", "admin12345", "letmein1234"]);

export const passwordPolicy = z
  .string()
  .min(10, "Password must be at least 10 characters.")
  .max(128, "Password must be at most 128 characters.")
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), "Password must contain at least one letter and one number.")
  .refine((p) => !COMMON.has(p.toLowerCase()), "That password is too common. Choose a different one.");

const email = z.string().trim().toLowerCase().max(254).email("Enter a valid email address.");

export const registerBody = z
  .object({
    name: z.string().trim().min(2, "Enter your full name.").max(100).transform((s) => s.replace(/\s+/g, " ")),
    email,
    password: passwordPolicy,
    confirmPassword: z.string(),
  })
  .refine((v) => v.password === v.confirmPassword, { path: ["confirmPassword"], message: "Passwords do not match." })
  .refine((v) => !v.password.toLowerCase().includes(v.email.split("@")[0]) || v.email.split("@")[0].length < 4, {
    path: ["password"],
    message: "Password must not contain your email name.",
  });

export const loginBody = z.object({ email, password: z.string().min(1, "Enter your password.").max(128) });
export const verifyEmailBody = z.object({ token: z.string().min(20).max(200) });
export const resendBody = z.object({ email });

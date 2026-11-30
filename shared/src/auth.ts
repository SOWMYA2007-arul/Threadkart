/**
 * Auth & profile validation schemas, shared by the React forms and the Express API
 * so both sides enforce exactly the same rules.
 */
import { z } from 'zod';

export const USER_ROLES = ['CUSTOMER', 'SELLER', 'ADMIN'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const SELLER_TYPES = ['MANUFACTURER', 'WHOLESALER', 'RETAILER', 'WEAVER', 'TRADER'] as const;
export type SellerType = (typeof SELLER_TYPES)[number];

export const SELLER_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED'] as const;
export type SellerStatus = (typeof SELLER_STATUSES)[number];

export const emailSchema = z
  .string({ error: 'Email is required' })
  .trim()
  .toLowerCase()
  .max(254, 'Email is too long')
  .pipe(z.email({ error: 'Enter a valid email address' }));

/** 10–128 chars with at least one letter and one digit. Length matters more than symbols. */
export const passwordSchema = z
  .string({ error: 'Password is required' })
  .min(10, 'Use at least 10 characters')
  .max(128, 'Use at most 128 characters')
  .regex(/[A-Za-z]/, 'Include at least one letter')
  .regex(/[0-9]/, 'Include at least one number');

export const fullNameSchema = z
  .string({ error: 'Name is required' })
  .trim()
  .min(2, 'Name is too short')
  .max(120, 'Name is too long');

/** Indian mobile numbers, optionally with +91. Stored as entered digits. */
export const phoneSchema = z
  .string()
  .trim()
  .regex(/^(\+91)?[6-9][0-9]{9}$/, 'Enter a valid 10-digit mobile number');

export const gstinSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GSTIN');

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' || v === null ? undefined : v), schema.optional());

export const registerCustomerSchema = z.object({
  fullName: fullNameSchema,
  email: emailSchema,
  password: passwordSchema,
  phone: optional(phoneSchema),
});
export type RegisterCustomerInput = z.infer<typeof registerCustomerSchema>;

export const registerSellerSchema = registerCustomerSchema.extend({
  businessName: z.string().trim().min(2, 'Business name is too short').max(160),
  sellerType: z.enum(SELLER_TYPES, { error: 'Choose a business type' }),
  gstin: optional(gstinSchema),
});
export type RegisterSellerInput = z.infer<typeof registerSellerSchema>;

export const loginSchema = z.object({
  email: emailSchema,
  // No strength rules on login: just bound the size so hashing can't be abused.
  password: z.string().min(1, 'Password is required').max(128),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const forgotPasswordSchema = z.object({ email: emailSchema });
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

const tokenSchema = z.string().trim().min(20, 'Invalid or expired link').max(200);

export const resetPasswordSchema = z.object({ token: tokenSchema, password: passwordSchema });
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export const verifyEmailSchema = z.object({ token: tokenSchema });
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;

export const updateProfileSchema = z
  .object({
    fullName: fullNameSchema.optional(),
    phone: z.union([phoneSchema, z.literal('')]).optional(),
  })
  .refine((v) => v.fullName !== undefined || v.phone !== undefined, {
    error: 'Nothing to update',
  });
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required').max(128),
    newPassword: passwordSchema,
  })
  .refine((v) => v.currentPassword !== v.newPassword, {
    error: 'New password must be different',
    path: ['newPassword'],
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

// ---------- Response shapes ----------

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  role: UserRole;
  emailVerified: boolean;
  createdAt: string;
  seller: { id: string; businessName: string; status: SellerStatus } | null;
}

export interface AuthResponse {
  accessToken: string;
  /** seconds until the access token expires */
  expiresIn: number;
  user: AuthUser;
}

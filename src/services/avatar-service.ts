import { getBrowserSupabase } from "@/lib/supabase/client";
import { classifyDbError, RemotePersistenceError } from "@/lib/supabase/db-errors";
import { authService } from "./auth-service";

export const MAX_AVATAR_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
export const ALLOWED_AVATAR_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

const AVATAR_CLEANUP_KEY_PREFIX = "devvault-avatar-cleanup-";

function getCleanupStorageKey(userId: string): string {
  return `${AVATAR_CLEANUP_KEY_PREFIX}${userId}`;
}

export function getPendingAvatarCleanupPaths(userId: string): string[] {
  if (!userId || typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(getCleanupStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((p): p is string => typeof p === "string" && p.startsWith(`${userId}/`))
      : [];
  } catch {
    return [];
  }
}

function setPendingAvatarCleanupPaths(userId: string, paths: string[]): void {
  if (!userId || typeof localStorage === "undefined") return;
  try {
    const scoped = Array.from(
      new Set(paths.filter((p) => typeof p === "string" && p.startsWith(`${userId}/`)))
    );
    if (scoped.length === 0) {
      localStorage.removeItem(getCleanupStorageKey(userId));
    } else {
      localStorage.setItem(getCleanupStorageKey(userId), JSON.stringify(scoped));
    }
  } catch {
    // Non-fatal if storage quota is constrained
  }
}

function enqueuePendingAvatarCleanup(userId: string, path: string): void {
  if (!path || !path.startsWith(`${userId}/`)) return;
  const existing = getPendingAvatarCleanupPaths(userId);
  if (!existing.includes(path)) {
    setPendingAvatarCleanupPaths(userId, [...existing, path]);
  }
}

export interface CropArea {
  x: number; // Top-left X in source image pixels
  y: number; // Top-left Y in source image pixels
  size: number; // Square crop size in source image pixels
}

export interface AvatarValidationResult {
  valid: boolean;
  error?: string;
  image?: HTMLImageElement;
  width?: number;
  height?: number;
}

export const avatarService = {
  /**
   * Validates file size, MIME type, and decodability.
   */
  async validateAvatarFile(file: File): Promise<AvatarValidationResult> {
    if (!file) {
      return { valid: false, error: "No file selected." };
    }

    if (file.size === 0) {
      return { valid: false, error: "The selected file is empty (0 bytes)." };
    }

    if (file.size > MAX_AVATAR_SIZE_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      return {
        valid: false,
        error: `Image size (${sizeMb} MB) exceeds the maximum allowed limit of 5 MB.`,
      };
    }

    const mime = file.type.toLowerCase();
    if (!ALLOWED_AVATAR_MIME_TYPES.includes(mime as any)) {
      return {
        valid: false,
        error: "Unsupported file format. Please upload a JPG, PNG, or WebP image.",
      };
    }

    // Verify image decodability and dimensions
    return new Promise((resolve) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();

      img.onload = () => {
        URL.revokeObjectURL(objectUrl);
        if (img.naturalWidth === 0 || img.naturalHeight === 0) {
          resolve({ valid: false, error: "Corrupted image file: zero dimensions." });
        } else {
          resolve({
            valid: true,
            image: img,
            width: img.naturalWidth,
            height: img.naturalHeight,
          });
        }
      };

      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        resolve({ valid: false, error: "Failed to decode image. The file may be damaged or invalid." });
      };

      img.src = objectUrl;
    });
  },

  /**
   * Renders the designated crop area to a 512×512 canvas and exports as WebP Blob.
   */
  async cropToWebpBlob(
    image: HTMLImageElement,
    crop: CropArea,
    targetDimension = 512
  ): Promise<Blob> {
    const canvas = document.createElement("canvas");
    canvas.width = targetDimension;
    canvas.height = targetDimension;

    const ctx = canvas.getContext("2d", { willReadFrequently: false });
    if (!ctx) {
      throw new Error("Unable to create 2D canvas context for image processing.");
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    ctx.drawImage(
      image,
      crop.x,
      crop.y,
      crop.size,
      crop.size,
      0,
      0,
      targetDimension,
      targetDimension
    );

    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob);
          } else {
            // Fallback to jpeg if browser fails webp canvas export
            canvas.toBlob(
              (jpegBlob) => {
                if (jpegBlob) resolve(jpegBlob);
                else reject(new Error("Failed to generate image blob from canvas."));
              },
              "image/jpeg",
              0.92
            );
          }
        },
        "image/webp",
        0.92
      );
    });
  },

  /**
   * Generates a public URL for a given avatars storage path.
   */
  getPublicAvatarUrl(avatarPath: string): string {
    const supabase = getBrowserSupabase();
    if (!supabase || !avatarPath) return "";
    const { data } = supabase.storage.from("avatars").getPublicUrl(avatarPath);
    return data?.publicUrl || "";
  },

  /**
   * Complete avatar save pipeline:
   * 1. Uploads 512×512 WebP to avatars/{userId}/avatar-{uniqueId}.webp
   * 2. Retrieves public URL
   * 3. Updates public.profiles (avatar_path & avatar_url)
   * 4. Deletes previous avatar storage object upon success
   * 5. Cleans up new storage object if database update fails
   */
  async saveProfileAvatar(
    userId: string,
    imageBlob: Blob,
    previousAvatarPath?: string | null
  ): Promise<{ avatar_path: string; avatar_url: string }> {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      throw new Error("Supabase is not configured.");
    }

    // Generate unique storage path within user's isolated folder
    const uniqueId = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    const storagePath = `${userId}/avatar-${uniqueId}.webp`;

    // 1. Upload to Supabase Storage
    const { error: uploadError } = await supabase.storage
      .from("avatars")
      .upload(storagePath, imageBlob, {
        contentType: "image/webp",
        cacheControl: "3600",
        upsert: true,
      });

    if (uploadError) {
      throw new Error(`Storage upload failed: ${uploadError.message}`);
    }

    // 2. Retrieve public URL
    const publicUrl = this.getPublicAvatarUrl(storagePath);

    // 3. Update public.profiles record
    try {
      await authService.updateProfile(userId, {
        avatar_path: storagePath,
        avatar_url: publicUrl,
      });
    } catch (profileError: any) {
      // Rollback: delete newly uploaded object to prevent orphaned storage leak
      try {
        await supabase.storage.from("avatars").remove([storagePath]);
      } catch (cleanupErr) {
        console.warn("Failed to cleanup orphaned avatar after database error:", cleanupErr);
      }
      throw new Error(`Failed to update profile record: ${profileError.message || profileError}`);
    }

    // 4. Cleanup old avatar if different (enqueue for retry on storage error)
    if (
      previousAvatarPath &&
      previousAvatarPath !== storagePath &&
      previousAvatarPath.startsWith(`${userId}/`)
    ) {
      try {
        const { error: cleanupError } = await supabase.storage
          .from("avatars")
          .remove([previousAvatarPath]);
        if (cleanupError) {
          console.warn("Previous avatar cleanup failed; queueing retry:", cleanupError.message);
          enqueuePendingAvatarCleanup(userId, previousAvatarPath);
        }
      } catch (cleanupErr) {
        console.warn("Previous avatar cleanup threw; queueing retry:", cleanupErr);
        enqueuePendingAvatarCleanup(userId, previousAvatarPath);
      }
    }

    await this.flushPendingAvatarCleanup(userId);
    return { avatar_path: storagePath, avatar_url: publicUrl };
  },

  /**
   * Retries removal of any orphaned avatar paths queued strictly under userId's prefix.
   */
  async flushPendingAvatarCleanup(userId: string): Promise<string[]> {
    const supabase = getBrowserSupabase();
    const pending = getPendingAvatarCleanupPaths(userId);
    if (!supabase || !userId || pending.length === 0) return pending;

    const remaining: string[] = [];
    for (const orphanPath of pending) {
      if (!orphanPath.startsWith(`${userId}/`)) continue;
      try {
        const { error } = await supabase.storage.from("avatars").remove([orphanPath]);
        if (error) {
          remaining.push(orphanPath);
        }
      } catch {
        remaining.push(orphanPath);
      }
    }
    setPendingAvatarCleanupPaths(userId, remaining);
    return remaining;
  },

  /**
   * Avatar removal pipeline with compensating DB rollback and retryable orphan tracking:
   * Note: Supabase PostgreSQL and Storage do not share cross-system ACID transactions.
   * 1. Snapshots the user's current profile avatar reference (`avatar_path`, `avatar_url`).
   * 2. Clears `public.profiles` (`avatar_path = null`, `avatar_url = null`).
   * 3. Deletes the user-owned storage object (`${userId}/...`).
   * 4. If storage deletion fails, attempts a compensating restore of `public.profiles`
   *    so DB and Storage remain consistent, and throws explicitly. If compensating restore
   *    also fails, records the storage path in retryable cleanup storage and throws.
   */
  async removeProfileAvatar(
    userId: string,
    currentAvatarPath?: string | null
  ): Promise<void> {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      throw new Error("Supabase is not configured.");
    }

    // Reject foreign path tampering and snapshot existing DB reference for compensation
    if (currentAvatarPath && !currentAvatarPath.startsWith(`${userId}/`)) {
      throw new RemotePersistenceError(
        "Unauthorized: Avatar path does not belong to current user.",
        {
          category: "authorization",
          retryable: false,
          code: "42501",
          operation: "removeProfileAvatar",
        }
      );
    }

    let previousPath: string | null = currentAvatarPath ?? null;
    let previousUrl: string | null = previousPath ? this.getPublicAvatarUrl(previousPath) : null;

    try {
      const { data: existingProfile } = await (supabase.from("profiles") as any)
        .select("avatar_path, avatar_url")
        .eq("id", userId)
        .maybeSingle();
      if (existingProfile) {
        if (
          typeof existingProfile.avatar_path === "string" &&
          existingProfile.avatar_path.startsWith(`${userId}/`)
        ) {
          previousPath = existingProfile.avatar_path;
        }
        if (typeof existingProfile.avatar_url === "string") {
          previousUrl = existingProfile.avatar_url;
        }
      }
    } catch {
      // Proceed with caller-supplied path snapshot if pre-read fails
    }

    // 1. Update database record first (preserving DB consistency check)
    await authService.updateProfile(userId, {
      avatar_path: null,
      avatar_url: null,
    });

    // 2. Delete storage object when an owned path exists; compensate DB if storage fails
    if (previousPath && previousPath.startsWith(`${userId}/`)) {
      let storageFailure: unknown = null;
      try {
        const { error: removeError } = await supabase.storage
          .from("avatars")
          .remove([previousPath]);
        if (removeError) {
          storageFailure = removeError;
        }
      } catch (err) {
        storageFailure = err;
      }

      if (storageFailure) {
        const classified = classifyDbError(storageFailure);
        let rollbackSucceeded = false;
        try {
          await authService.updateProfile(userId, {
            avatar_path: previousPath,
            avatar_url: previousUrl,
          });
          rollbackSucceeded = true;
        } catch {
          rollbackSucceeded = false;
        }

        if (rollbackSucceeded) {
          throw new RemotePersistenceError(
            `Failed to delete avatar from storage (${classified.message}); profile avatar reference was restored.`,
            {
              category: classified.category,
              retryable: classified.retryable,
              code: classified.code || "STORAGE_REMOVE_FAILED",
              operation: "removeProfileAvatar",
              originalError: storageFailure,
            }
          );
        }

        enqueuePendingAvatarCleanup(userId, previousPath);
        throw new RemotePersistenceError(
          `Profile avatar reference cleared, but storage deletion (${classified.message}) and profile restore both failed. Orphaned file queued for retryable cleanup.`,
          {
            category: classified.category,
            retryable: true,
            code: classified.code || "AVATAR_PARTIAL_REMOVAL",
            operation: "removeProfileAvatar",
            originalError: storageFailure,
          }
        );
      }
    }

    await this.flushPendingAvatarCleanup(userId);
  },
};

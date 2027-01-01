import { type FeedbackCategory } from "@/lib/beta/feedback-categories";

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type PlatformEnum =
  | "GITHUB"
  | "YOUTUBE"
  | "INSTAGRAM"
  | "WEBSITE"
  | "DOCS"
  | "DESIGN"
  | "TOOL";

export type ResourceStatusEnum = "To explore" | "Exploring" | "Completed";

export type CoverTone = "rust" | "ink" | "sage" | "sand" | "paper";

export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          full_name: string | null;
          email: string | null;
          avatar_url: string | null;
          avatar_path: string | null;
          role_title: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          full_name?: string | null;
          email?: string | null;
          avatar_url?: string | null;
          avatar_path?: string | null;
          role_title?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          full_name?: string | null;
          email?: string | null;
          avatar_url?: string | null;
          avatar_path?: string | null;
          role_title?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "profiles_id_fkey";
            columns: ["id"];
            isOneToOne: true;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      resources: {
        Row: {
          id: string;
          user_id: string;
          title: string;
          original_url: string | null;
          normalized_url: string | null;
          description: string | null;
          thumbnail_url: string | null;
          source_domain: string | null;
          platform: string;
          category: string;
          status: ResourceStatusEnum;
          personal_notes: string | null;
          read_time: string | null;
          author_name: string | null;
          is_pinned: boolean;
          is_favorite: boolean;
          progress: number;
          created_at: string;
          updated_at: string;
          explored_at: string | null;
        };
        Insert: {
          id?: string;
          user_id: string;
          title: string;
          original_url?: string | null;
          normalized_url?: string | null;
          description?: string | null;
          thumbnail_url?: string | null;
          source_domain?: string | null;
          platform?: string;
          category?: string;
          status?: ResourceStatusEnum;
          personal_notes?: string | null;
          read_time?: string | null;
          author_name?: string | null;
          is_pinned?: boolean;
          is_favorite?: boolean;
          progress?: number;
          created_at?: string;
          updated_at?: string;
          explored_at?: string | null;
        };
        Update: {
          id?: string;
          user_id?: string;
          title?: string;
          original_url?: string | null;
          normalized_url?: string | null;
          description?: string | null;
          thumbnail_url?: string | null;
          source_domain?: string | null;
          platform?: string;
          category?: string;
          status?: ResourceStatusEnum;
          personal_notes?: string | null;
          read_time?: string | null;
          author_name?: string | null;
          is_pinned?: boolean;
          is_favorite?: boolean;
          progress?: number;
          created_at?: string;
          updated_at?: string;
          explored_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "resources_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          }
        ];
      };
      collections: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          description: string | null;
          cover_tone: CoverTone;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          description?: string | null;
          cover_tone?: CoverTone;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          description?: string | null;
          cover_tone?: CoverTone;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "collections_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          }
        ];
      };
      collection_resources: {
        Row: {
          id: string;
          collection_id: string;
          resource_id: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          collection_id: string;
          resource_id: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          collection_id?: string;
          resource_id?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "collection_resources_collection_id_fkey";
            columns: ["collection_id"];
            isOneToOne: false;
            referencedRelation: "collections";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "collection_resources_resource_id_fkey";
            columns: ["resource_id"];
            isOneToOne: false;
            referencedRelation: "resources";
            referencedColumns: ["id"];
          }
        ];
      };
      tags: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tags_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          }
        ];
      };
      resource_tags: {
        Row: {
          resource_id: string;
          tag_id: string;
        };
        Insert: {
          resource_id: string;
          tag_id: string;
        };
        Update: {
          resource_id?: string;
          tag_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "resource_tags_resource_id_fkey";
            columns: ["resource_id"];
            isOneToOne: false;
            referencedRelation: "resources";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "resource_tags_tag_id_fkey";
            columns: ["tag_id"];
            isOneToOne: false;
            referencedRelation: "tags";
            referencedColumns: ["id"];
          }
        ];
      };
      activity_events: {
        Row: {
          id: string;
          user_id: string;
          resource_id: string | null;
          event_type: string;
          metadata: Json | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          resource_id?: string | null;
          event_type: string;
          metadata?: Json | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          resource_id?: string | null;
          event_type?: string;
          metadata?: Json | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "activity_events_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "activity_events_resource_id_fkey";
            columns: ["resource_id"];
            isOneToOne: false;
            referencedRelation: "resources";
            referencedColumns: ["id"];
          }
        ];
      };
      saved_searches: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          search_query: string | null;
          platform: string | null;
          category: string | null;
          status: string | null;
          collection: string | null;
          tags: string[];
          is_favorite: boolean | null;
          is_pinned: boolean | null;
          is_bookmarked: boolean | null;
          date_preset: string | null;
          date_from: string | null;
          date_to: string | null;
          sort_order: string;
          created_at: string;
          updated_at: string;
          last_used_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          search_query?: string | null;
          platform?: string | null;
          category?: string | null;
          status?: string | null;
          collection?: string | null;
          tags?: string[];
          is_favorite?: boolean | null;
          is_pinned?: boolean | null;
          is_bookmarked?: boolean | null;
          date_preset?: string | null;
          date_from?: string | null;
          date_to?: string | null;
          sort_order?: string;
          created_at?: string;
          updated_at?: string;
          last_used_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          search_query?: string | null;
          platform?: string | null;
          category?: string | null;
          status?: string | null;
          collection?: string | null;
          tags?: string[];
          is_favorite?: boolean | null;
          is_pinned?: boolean | null;
          is_bookmarked?: boolean | null;
          date_preset?: string | null;
          date_from?: string | null;
          date_to?: string | null;
          sort_order?: string;
          created_at?: string;
          updated_at?: string;
          last_used_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "saved_searches_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          }
        ];
      };
      user_roles: {
        Row: {
          user_id: string;
          role: "admin";
          granted_by: string | null;
          created_at: string;
        };
        Insert: {
          user_id: string;
          role: "admin";
          granted_by?: string | null;
          created_at?: string;
        };
        Update: {
          user_id?: string;
          role?: "admin";
          granted_by?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "user_roles_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      beta_testers: {
        Row: {
          id: string;
          email: string;
          normalized_email: string;
          user_id: string | null;
          status: "invited" | "active" | "revoked";
          cohort: string | null;
          notes: string | null;
          invited_by: string | null;
          invited_at: string;
          activated_at: string | null;
          revoked_at: string | null;
        };
        Insert: {
          id?: string;
          email: string;
          user_id?: string | null;
          status?: "invited" | "active" | "revoked";
          cohort?: string | null;
          notes?: string | null;
          invited_by?: string | null;
          invited_at?: string;
          activated_at?: string | null;
          revoked_at?: string | null;
        };
        Update: {
          id?: string;
          email?: string;
          user_id?: string | null;
          status?: "invited" | "active" | "revoked";
          cohort?: string | null;
          notes?: string | null;
          invited_by?: string | null;
          invited_at?: string;
          activated_at?: string | null;
          revoked_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "beta_testers_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      beta_feedback: {
        Row: {
          id: string;
          user_id: string;
          beta_tester_id: string | null;
          category: FeedbackCategory;
          custom_category: string | null;
          severity: "low" | "medium" | "high" | "critical";
          title: string;
          description: string;
          status: "new" | "triaged" | "in_progress" | "resolved" | "wont_fix";
          app_version: string | null;
          route_context: string | null;
          viewport: string | null;
          browser_info: string | null;
          is_online: boolean | null;
          sync_status: "synced" | "local" | "syncing" | "error" | "offline" | null;
          admin_notes: string | null;
          report_number: number | null;
          assignee_id: string | null;
          duplicate_of: string | null;
          triaged_by: string | null;
          triaged_at: string | null;
          resolved_at: string | null;
          idempotency_key: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          beta_tester_id?: string | null;
          category: FeedbackCategory;
          custom_category?: string | null;
          severity?: "low" | "medium" | "high" | "critical";
          title: string;
          description: string;
          status?: "new" | "triaged" | "in_progress" | "resolved" | "wont_fix";
          app_version?: string | null;
          route_context?: string | null;
          viewport?: string | null;
          browser_info?: string | null;
          is_online?: boolean | null;
          sync_status?: "synced" | "local" | "syncing" | "error" | "offline" | null;
          admin_notes?: string | null;
          report_number?: number | null;
          assignee_id?: string | null;
          duplicate_of?: string | null;
          triaged_by?: string | null;
          triaged_at?: string | null;
          resolved_at?: string | null;
          idempotency_key?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          beta_tester_id?: string | null;
          category?: FeedbackCategory;
          custom_category?: string | null;
          severity?: "low" | "medium" | "high" | "critical";
          title?: string;
          description?: string;
          status?: "new" | "triaged" | "in_progress" | "resolved" | "wont_fix";
          app_version?: string | null;
          route_context?: string | null;
          viewport?: string | null;
          browser_info?: string | null;
          is_online?: boolean | null;
          sync_status?: "synced" | "local" | "syncing" | "error" | "offline" | null;
          admin_notes?: string | null;
          report_number?: number | null;
          assignee_id?: string | null;
          duplicate_of?: string | null;
          triaged_by?: string | null;
          triaged_at?: string | null;
          resolved_at?: string | null;
          idempotency_key?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "beta_feedback_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "beta_feedback_beta_tester_id_fkey";
            columns: ["beta_tester_id"];
            isOneToOne: false;
            referencedRelation: "beta_testers";
            referencedColumns: ["id"];
          }
        ];
      };
      beta_feedback_attachments: {
        Row: {
          id: string;
          feedback_id: string;
          user_id: string;
          storage_path: string;
          file_name: string;
          mime_type: "image/jpeg" | "image/png" | "image/webp";
          size_bytes: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          feedback_id: string;
          user_id: string;
          storage_path: string;
          file_name: string;
          mime_type: "image/jpeg" | "image/png" | "image/webp";
          size_bytes: number;
          created_at?: string;
        };
        Update: {
          id?: string;
          feedback_id?: string;
          user_id?: string;
          storage_path?: string;
          file_name?: string;
          mime_type?: "image/jpeg" | "image/png" | "image/webp";
          size_bytes?: number;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "beta_feedback_attachments_feedback_id_fkey";
            columns: ["feedback_id"];
            isOneToOne: false;
            referencedRelation: "beta_feedback";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "beta_feedback_attachments_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          }
        ];
      };
      admin_audit_log: {
        Row: {
          id: number;
          actor_id: string | null;
          actor_name: string;
          area: "feedback" | "testers" | "users" | "access" | "overview" | "export" | "system";
          action: string;
          target_id: string | null;
          metadata: Json;
          created_at: string;
        };
        Insert: {
          actor_id?: string | null;
          actor_name: string;
          area: "feedback" | "testers" | "users" | "access" | "overview" | "export" | "system";
          action: string;
          target_id?: string | null;
          metadata?: Json;
          created_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      beta_feedback_replies: {
        Row: {
          id: string;
          feedback_id: string;
          author_id: string | null;
          body: string;
          idempotency_key: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          feedback_id: string;
          author_id?: string | null;
          body: string;
          idempotency_key?: string | null;
          created_at?: string;
        };
        Update: {
          body?: string;
        };
        Relationships: [
          {
            foreignKeyName: "beta_feedback_replies_feedback_id_fkey";
            columns: ["feedback_id"];
            isOneToOne: false;
            referencedRelation: "beta_feedback";
            referencedColumns: ["id"];
          }
        ];
      };
      email_events: {
        Row: {
          id: number;
          provider_event_id: string;
          message_id: string;
          workflow: string;
          event: "accepted" | "delivered" | "bounced" | "complained" | "failed";
          recipient_hash: string | null;
          created_at: string;
        };
        Insert: {
          provider_event_id: string;
          message_id: string;
          workflow: string;
          event: "accepted" | "delivered" | "bounced" | "complained" | "failed";
          recipient_hash?: string | null;
          created_at?: string;
        };
        Update: {
          event?: "accepted" | "delivered" | "bounced" | "complained" | "failed";
        };
        Relationships: [];
      };
      page_vitals: {
        Row: {
          id: number;
          route: string;
          device: "phone" | "desktop";
          metric: "FCP" | "LCP" | "INP" | "CLS";
          value: number;
          sample_key: string | null;
          created_at: string;
        };
        Insert: {
          route: string;
          device: "phone" | "desktop";
          metric: "FCP" | "LCP" | "INP" | "CLS";
          value: number;
          sample_key?: string | null;
          created_at?: string;
        };
        Update: {
          value?: number;
          sample_key?: string | null;
        };
        Relationships: [];
      };
      service_checks: {
        Row: {
          id: number;
          service: string;
          ok: boolean;
          duration_ms: number;
          created_at: string;
        };
        Insert: {
          service: string;
          ok: boolean;
          duration_ms: number;
          created_at?: string;
        };
        Update: {
          ok?: boolean;
        };
        Relationships: [];
      };
      metadata_events: {
        Row: {
          id: number;
          provider: "github" | "youtube" | "instagram" | "website" | null;
          outcome: "found" | "empty" | "failed" | "refused" | "limited";
          error_code: string | null;
          duration_ms: number;
          from_cache: boolean;
          created_at: string;
        };
        Insert: {
          provider?: "github" | "youtube" | "instagram" | "website" | null;
          outcome: "found" | "empty" | "failed" | "refused" | "limited";
          error_code?: string | null;
          duration_ms: number;
          from_cache?: boolean;
          created_at?: string;
        };
        Update: {
          outcome?: "found" | "empty" | "failed" | "refused" | "limited";
        };
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      create_resource_atomic: {
        Args: {
          p_title: string;
          p_id?: string | null;
          p_original_url?: string | null;
          p_normalized_url?: string | null;
          p_description?: string | null;
          p_thumbnail_url?: string | null;
          p_source_domain?: string | null;
          p_platform?: string | null;
          p_category?: string | null;
          p_status?: string | null;
          p_personal_notes?: string | null;
          p_read_time?: string | null;
          p_is_pinned?: boolean | null;
          p_is_favorite?: boolean | null;
          p_progress?: number | null;
          p_tags?: string[] | null;
          p_collection_id?: string | null;
          p_collection_name?: string | null;
          p_event_metadata?: Json | null;
        };
        Returns: {
          resource: Database["public"]["Tables"]["resources"]["Row"];
          tags: string[];
          collection_id: string | null;
          collection_name: string | null;
          activity_event_id: string | null;
          is_duplicate: boolean;
        };
      };
      search_user_resources: {
        Args: {
          search_query?: string | null;
          filter_platform?: string | null;
          filter_category?: string | null;
          filter_status?: string | null;
          filter_collection?: string | null;
          filter_tags?: string[] | null;
          filter_favorite?: boolean | null;
          filter_pinned?: boolean | null;
          filter_date_from?: string | null;
          filter_date_to?: string | null;
          filter_bookmarked?: boolean | null;
          page_limit?: number | null;
          page_offset?: number | null;
        };
        Returns: {
          id: string;
          user_id: string;
          title: string;
          original_url: string | null;
          normalized_url: string | null;
          description: string | null;
          thumbnail_url: string | null;
          source_domain: string | null;
          platform: string;
          category: string;
          status: ResourceStatusEnum;
          personal_notes: string | null;
          read_time: string | null;
          author_name: string | null;
          is_pinned: boolean;
          is_favorite: boolean;
          progress: number;
          created_at: string;
          updated_at: string;
          explored_at: string | null;
          rank: number;
          total_count: number;
        }[];
      };
      admin_history: {
        Args: {
          p_days: number;
        };
        Returns: Json;
      };
      prune_admin_telemetry: {
        Args: {
          p_keep_days?: number;
        };
        Returns: Json;
      };
      upsert_page_vital: {
        Args: {
          p_route: string;
          p_device: string;
          p_metric: string;
          p_value: number;
          p_sample_key?: string | null;
        };
        Returns: undefined;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
}

export type ProfileRow = Database["public"]["Tables"]["profiles"]["Row"];
export type ResourceRow = Database["public"]["Tables"]["resources"]["Row"];
export type CollectionRow = Database["public"]["Tables"]["collections"]["Row"];
export type TagRow = Database["public"]["Tables"]["tags"]["Row"];
export type ActivityEventRow = Database["public"]["Tables"]["activity_events"]["Row"];
export type SavedSearchRow = Database["public"]["Tables"]["saved_searches"]["Row"];
export type SavedSearchInsert = Database["public"]["Tables"]["saved_searches"]["Insert"];
export type SavedSearchUpdate = Database["public"]["Tables"]["saved_searches"]["Update"];

/*
 * AUTO-GENERATED FILE — DO NOT EDIT MANUALLY.
 * Generated from the local Supabase PostgreSQL schema via `npm run db:types`.
 * Frontend domain types remain in `src/types/*` (strictly decoupled from DB rows).
 */

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "audit_logs": {
                  Row: {
                    "actor_id": string | null,"actor_kind": string,"actor_name": string,"event_type": string,"household_id": string | null,"id": string,"invitation_id": string | null,"metadata": NonNullable<Json>,"occurred_at": string,"summary": string,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"actor_kind": string,"actor_name": string,"event_type": string,"household_id"?: string | null,"id"?: string,"invitation_id"?: string | null,"metadata"?: NonNullable<Json>,"occurred_at"?: string,"summary": string,"wedding_id": string
                  }
                  Update: {
                    "actor_id"?: string | null,"actor_kind"?: string,"actor_name"?: string,"event_type"?: string,"household_id"?: string | null,"id"?: string,"invitation_id"?: string | null,"metadata"?: NonNullable<Json>,"occurred_at"?: string,"summary"?: string,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "audit_logs_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "audit_logs_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "audit_logs_wedding_id_household_id_fkey"
      columns: ["wedding_id","household_id"]
isOneToOne: false
      referencedRelation: "households"
      referencedColumns: ["wedding_id","id"]
    },{
      foreignKeyName: "audit_logs_wedding_id_invitation_id_fkey"
      columns: ["wedding_id","invitation_id"]
isOneToOne: false
      referencedRelation: "invitations"
      referencedColumns: ["wedding_id","id"]
    }
                  ]
                },"email_deliveries": {
                  Row: {
                    "attempt_count": number,"audience": string | null,"batch_id": string,"bounced_at": string | null,"business_event_ref": string | null,"cancelled_at": string | null,"completed_at": string | null,"created_at": string,"created_by": string | null,"delivered_at": string | null,"error_reason": string | null,"failure_code": string | null,"fencing_token": number,"household_id": string | null,"id": string,"idempotency_key": string | null,"invitation_id": string | null,"kind": string,"lease_expires_at": string | null,"lease_owner": string | null,"max_attempts": number,"next_retry_at": string | null,"provider_message_id": string | null,"provider_mode": string,"recipient_email": string,"render_context": NonNullable<Json>,"reply_to_email": string | null,"scheduled_for": string,"sent_at": string | null,"status": string,"subject": string,"template_id": string | null,"template_version": number,"updated_at": string,"version": number,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempt_count"?: number,"audience"?: string | null,"batch_id"?: string,"bounced_at"?: string | null,"business_event_ref"?: string | null,"cancelled_at"?: string | null,"completed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"delivered_at"?: string | null,"error_reason"?: string | null,"failure_code"?: string | null,"fencing_token"?: number,"household_id"?: string | null,"id"?: string,"idempotency_key"?: string | null,"invitation_id"?: string | null,"kind": string,"lease_expires_at"?: string | null,"lease_owner"?: string | null,"max_attempts"?: number,"next_retry_at"?: string | null,"provider_message_id"?: string | null,"provider_mode"?: string,"recipient_email": string,"render_context"?: NonNullable<Json>,"reply_to_email"?: string | null,"scheduled_for"?: string,"sent_at"?: string | null,"status"?: string,"subject": string,"template_id"?: string | null,"template_version"?: number,"updated_at"?: string,"version"?: number,"wedding_id": string
                  }
                  Update: {
                    "attempt_count"?: number,"audience"?: string | null,"batch_id"?: string,"bounced_at"?: string | null,"business_event_ref"?: string | null,"cancelled_at"?: string | null,"completed_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"delivered_at"?: string | null,"error_reason"?: string | null,"failure_code"?: string | null,"fencing_token"?: number,"household_id"?: string | null,"id"?: string,"idempotency_key"?: string | null,"invitation_id"?: string | null,"kind"?: string,"lease_expires_at"?: string | null,"lease_owner"?: string | null,"max_attempts"?: number,"next_retry_at"?: string | null,"provider_message_id"?: string | null,"provider_mode"?: string,"recipient_email"?: string,"render_context"?: NonNullable<Json>,"reply_to_email"?: string | null,"scheduled_for"?: string,"sent_at"?: string | null,"status"?: string,"subject"?: string,"template_id"?: string | null,"template_version"?: number,"updated_at"?: string,"version"?: number,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "email_deliveries_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "email_deliveries_template_id_fkey"
      columns: ["template_id"]
isOneToOne: false
      referencedRelation: "email_templates"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "email_deliveries_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "email_deliveries_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "email_deliveries_wedding_id_household_id_fkey"
      columns: ["wedding_id","household_id"]
isOneToOne: false
      referencedRelation: "households"
      referencedColumns: ["wedding_id","id"]
    },{
      foreignKeyName: "email_deliveries_wedding_id_invitation_id_fkey"
      columns: ["wedding_id","invitation_id"]
isOneToOne: false
      referencedRelation: "invitations"
      referencedColumns: ["wedding_id","id"]
    }
                  ]
                },"email_templates": {
                  Row: {
                    "body_template": string,"created_at": string,"id": string,"is_active": boolean,"kind": string,"subject_template": string,"updated_at": string,"updated_by": string | null,"version": number,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "body_template": string,"created_at"?: string,"id"?: string,"is_active"?: boolean,"kind": string,"subject_template": string,"updated_at"?: string,"updated_by"?: string | null,"version"?: number,"wedding_id": string
                  }
                  Update: {
                    "body_template"?: string,"created_at"?: string,"id"?: string,"is_active"?: boolean,"kind"?: string,"subject_template"?: string,"updated_at"?: string,"updated_by"?: string | null,"version"?: number,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "email_templates_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "email_templates_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "email_templates_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    }
                  ]
                },"event_invitations": {
                  Row: {
                    "created_at": string,"event_id": string,"household_id": string,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"event_id": string,"household_id": string,"wedding_id": string
                  }
                  Update: {
                    "created_at"?: string,"event_id"?: string,"household_id"?: string,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "event_invitations_wedding_id_event_id_fkey"
      columns: ["wedding_id","event_id"]
isOneToOne: false
      referencedRelation: "events"
      referencedColumns: ["wedding_id","id"]
    },{
      foreignKeyName: "event_invitations_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "event_invitations_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "event_invitations_wedding_id_household_id_fkey"
      columns: ["wedding_id","household_id"]
isOneToOne: false
      referencedRelation: "households"
      referencedColumns: ["wedding_id","id"]
    }
                  ]
                },"events": {
                  Row: {
                    "arrival_time": string | null,"created_at": string,"description": string,"ends_at": string,"id": string,"kind": string,"moments": NonNullable<Json>,"notes": (string)[],"photography_note": string | null,"sort_order": number,"starts_at": string,"title": string,"updated_at": string,"venue_ref": string,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "arrival_time"?: string | null,"created_at"?: string,"description"?: string,"ends_at": string,"id"?: string,"kind": string,"moments"?: NonNullable<Json>,"notes"?: (string)[],"photography_note"?: string | null,"sort_order"?: number,"starts_at": string,"title": string,"updated_at"?: string,"venue_ref": string,"wedding_id": string
                  }
                  Update: {
                    "arrival_time"?: string | null,"created_at"?: string,"description"?: string,"ends_at"?: string,"id"?: string,"kind"?: string,"moments"?: NonNullable<Json>,"notes"?: (string)[],"photography_note"?: string | null,"sort_order"?: number,"starts_at"?: string,"title"?: string,"updated_at"?: string,"venue_ref"?: string,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "events_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "events_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    }
                  ]
                },"guest_messages": {
                  Row: {
                    "archived_at": string | null,"author_name": string,"body": string,"created_at": string,"household_id": string,"id": string,"read_at": string | null,"read_by": string | null,"updated_at": string,"version": number,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"author_name": string,"body": string,"created_at"?: string,"household_id": string,"id"?: string,"read_at"?: string | null,"read_by"?: string | null,"updated_at"?: string,"version"?: number,"wedding_id": string
                  }
                  Update: {
                    "archived_at"?: string | null,"author_name"?: string,"body"?: string,"created_at"?: string,"household_id"?: string,"id"?: string,"read_at"?: string | null,"read_by"?: string | null,"updated_at"?: string,"version"?: number,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "guest_messages_read_by_fkey"
      columns: ["read_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "guest_messages_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "guest_messages_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "guest_messages_wedding_id_household_id_fkey"
      columns: ["wedding_id","household_id"]
isOneToOne: true
      referencedRelation: "households"
      referencedColumns: ["wedding_id","id"]
    }
                  ]
                },"guests": {
                  Row: {
                    "age_group": string,"archived_at": string | null,"created_at": string,"dietary_notes": string | null,"email": string | null,"first_name": string,"household_id": string,"id": string,"is_primary": boolean,"last_name": string,"notes": string | null,"phone": string | null,"plus_one_of": string | null,"updated_at": string,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "age_group"?: string,"archived_at"?: string | null,"created_at"?: string,"dietary_notes"?: string | null,"email"?: string | null,"first_name": string,"household_id": string,"id"?: string,"is_primary"?: boolean,"last_name"?: string,"notes"?: string | null,"phone"?: string | null,"plus_one_of"?: string | null,"updated_at"?: string,"wedding_id": string
                  }
                  Update: {
                    "age_group"?: string,"archived_at"?: string | null,"created_at"?: string,"dietary_notes"?: string | null,"email"?: string | null,"first_name"?: string,"household_id"?: string,"id"?: string,"is_primary"?: boolean,"last_name"?: string,"notes"?: string | null,"phone"?: string | null,"plus_one_of"?: string | null,"updated_at"?: string,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "guests_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "guests_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "guests_wedding_id_household_id_fkey"
      columns: ["wedding_id","household_id"]
isOneToOne: false
      referencedRelation: "households"
      referencedColumns: ["wedding_id","id"]
    },{
      foreignKeyName: "guests_wedding_id_plus_one_of_fkey"
      columns: ["wedding_id","plus_one_of"]
isOneToOne: false
      referencedRelation: "guests"
      referencedColumns: ["wedding_id","id"]
    }
                  ]
                },"households": {
                  Row: {
                    "created_at": string,"id": string,"name": string,"plus_one_allowed": boolean,"salutation": string,"seats_allocated": number,"tags": (string)[],"updated_at": string,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"name": string,"plus_one_allowed"?: boolean,"salutation": string,"seats_allocated": number,"tags"?: (string)[],"updated_at"?: string,"wedding_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"name"?: string,"plus_one_allowed"?: boolean,"salutation"?: string,"seats_allocated"?: number,"tags"?: (string)[],"updated_at"?: string,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "households_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "households_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    }
                  ]
                },"import_jobs": {
                  Row: {
                    "completed_at": string | null,"created_at": string,"created_by": string,"error_summary": string | null,"file_name": string,"guests_created": number,"households_created": number,"households_reused": number,"id": string,"idempotency_key": string | null,"job_kind": string,"payload_hash": string | null,"report_format": string | null,"report_key": string | null,"request_id": string | null,"result_summary": NonNullable<Json>,"rows_failed": number,"rows_skipped": number,"rows_submitted": number,"status": string,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "completed_at"?: string | null,"created_at"?: string,"created_by": string,"error_summary"?: string | null,"file_name": string,"guests_created"?: number,"households_created"?: number,"households_reused"?: number,"id"?: string,"idempotency_key"?: string | null,"job_kind"?: string,"payload_hash"?: string | null,"report_format"?: string | null,"report_key"?: string | null,"request_id"?: string | null,"result_summary"?: NonNullable<Json>,"rows_failed"?: number,"rows_skipped"?: number,"rows_submitted"?: number,"status"?: string,"wedding_id": string
                  }
                  Update: {
                    "completed_at"?: string | null,"created_at"?: string,"created_by"?: string,"error_summary"?: string | null,"file_name"?: string,"guests_created"?: number,"households_created"?: number,"households_reused"?: number,"id"?: string,"idempotency_key"?: string | null,"job_kind"?: string,"payload_hash"?: string | null,"report_format"?: string | null,"report_key"?: string | null,"request_id"?: string | null,"result_summary"?: NonNullable<Json>,"rows_failed"?: number,"rows_skipped"?: number,"rows_submitted"?: number,"status"?: string,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "import_jobs_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "import_jobs_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "import_jobs_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    }
                  ]
                },"invitations": {
                  Row: {
                    "access_count": number,"created_at": string,"created_by_user_id": string | null,"delivery_mode": string | null,"expires_at": string,"household_id": string,"id": string,"key_version": number,"last_accessed_at": string | null,"last_reminder_at": string | null,"opened_at": string | null,"replaced_by_invitation_id": string | null,"revoked_at": string | null,"revoked_reason": string | null,"sent_at": string | null,"status": string,"token_ciphertext": string,"token_hash": string,"token_nonce": string,"updated_at": string,"version": number,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "access_count"?: number,"created_at"?: string,"created_by_user_id"?: string | null,"delivery_mode"?: string | null,"expires_at": string,"household_id": string,"id"?: string,"key_version"?: number,"last_accessed_at"?: string | null,"last_reminder_at"?: string | null,"opened_at"?: string | null,"replaced_by_invitation_id"?: string | null,"revoked_at"?: string | null,"revoked_reason"?: string | null,"sent_at"?: string | null,"status"?: string,"token_ciphertext": string,"token_hash": string,"token_nonce": string,"updated_at"?: string,"version"?: number,"wedding_id": string
                  }
                  Update: {
                    "access_count"?: number,"created_at"?: string,"created_by_user_id"?: string | null,"delivery_mode"?: string | null,"expires_at"?: string,"household_id"?: string,"id"?: string,"key_version"?: number,"last_accessed_at"?: string | null,"last_reminder_at"?: string | null,"opened_at"?: string | null,"replaced_by_invitation_id"?: string | null,"revoked_at"?: string | null,"revoked_reason"?: string | null,"sent_at"?: string | null,"status"?: string,"token_ciphertext"?: string,"token_hash"?: string,"token_nonce"?: string,"updated_at"?: string,"version"?: number,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "invitations_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "invitations_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "invitations_wedding_id_household_id_fkey"
      columns: ["wedding_id","household_id"]
isOneToOne: false
      referencedRelation: "households"
      referencedColumns: ["wedding_id","id"]
    },{
      foreignKeyName: "invitations_wedding_id_replaced_by_invitation_id_fkey"
      columns: ["wedding_id","replaced_by_invitation_id"]
isOneToOne: false
      referencedRelation: "invitations"
      referencedColumns: ["wedding_id","id"]
    }
                  ]
                },"meal_options": {
                  Row: {
                    "active": boolean,"archived_at": string | null,"category": string,"children_only": boolean,"created_at": string,"description": string,"id": string,"label": string,"sort_order": number,"updated_at": string,"version": number,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"archived_at"?: string | null,"category": string,"children_only"?: boolean,"created_at"?: string,"description"?: string,"id"?: string,"label": string,"sort_order"?: number,"updated_at"?: string,"version"?: number,"wedding_id": string
                  }
                  Update: {
                    "active"?: boolean,"archived_at"?: string | null,"category"?: string,"children_only"?: boolean,"created_at"?: string,"description"?: string,"id"?: string,"label"?: string,"sort_order"?: number,"updated_at"?: string,"version"?: number,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "meal_options_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "meal_options_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    }
                  ]
                },"meal_selections": {
                  Row: {
                    "created_at": string,"dietary_notes": string | null,"guest_id": string,"id": string,"meal_option_id": string,"rsvp_id": string,"updated_at": string,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"dietary_notes"?: string | null,"guest_id": string,"id"?: string,"meal_option_id": string,"rsvp_id": string,"updated_at"?: string,"wedding_id": string
                  }
                  Update: {
                    "created_at"?: string,"dietary_notes"?: string | null,"guest_id"?: string,"id"?: string,"meal_option_id"?: string,"rsvp_id"?: string,"updated_at"?: string,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "meal_selections_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "meal_selections_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "meal_selections_wedding_id_guest_id_fkey"
      columns: ["wedding_id","guest_id"]
isOneToOne: false
      referencedRelation: "guests"
      referencedColumns: ["wedding_id","id"]
    },{
      foreignKeyName: "meal_selections_wedding_id_meal_option_id_fkey"
      columns: ["wedding_id","meal_option_id"]
isOneToOne: false
      referencedRelation: "meal_options"
      referencedColumns: ["wedding_id","id"]
    },{
      foreignKeyName: "meal_selections_wedding_id_meal_option_id_fkey"
      columns: ["wedding_id","meal_option_id"]
isOneToOne: false
      referencedRelation: "v_meal_summary"
      referencedColumns: ["wedding_id","meal_option_id"]
    },{
      foreignKeyName: "meal_selections_wedding_id_rsvp_id_fkey"
      columns: ["wedding_id","rsvp_id"]
isOneToOne: true
      referencedRelation: "rsvps"
      referencedColumns: ["wedding_id","id"]
    }
                  ]
                },"profiles": {
                  Row: {
                    "created_at": string,"email": string,"full_name": string,"id": string,"last_active_at": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"email": string,"full_name"?: string,"id": string,"last_active_at"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"email"?: string,"full_name"?: string,"id"?: string,"last_active_at"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"rsvps": {
                  Row: {
                    "deadline_override": boolean,"dietary_restrictions": string | null,"event_id": string,"guest_id": string,"household_id": string,"id": string,"invitation_id": string,"revision": number,"status": string,"submitted_at": string,"updated_at": string,"updated_by_actor": string,"updated_by_user_id": string | null,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "deadline_override"?: boolean,"dietary_restrictions"?: string | null,"event_id": string,"guest_id": string,"household_id": string,"id"?: string,"invitation_id": string,"revision"?: number,"status": string,"submitted_at"?: string,"updated_at"?: string,"updated_by_actor"?: string,"updated_by_user_id"?: string | null,"wedding_id": string
                  }
                  Update: {
                    "deadline_override"?: boolean,"dietary_restrictions"?: string | null,"event_id"?: string,"guest_id"?: string,"household_id"?: string,"id"?: string,"invitation_id"?: string,"revision"?: number,"status"?: string,"submitted_at"?: string,"updated_at"?: string,"updated_by_actor"?: string,"updated_by_user_id"?: string | null,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "rsvps_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "rsvps_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rsvps_wedding_id_guest_id_fkey"
      columns: ["wedding_id","guest_id"]
isOneToOne: false
      referencedRelation: "guests"
      referencedColumns: ["wedding_id","id"]
    },{
      foreignKeyName: "rsvps_wedding_id_household_id_event_id_fkey"
      columns: ["wedding_id","household_id","event_id"]
isOneToOne: false
      referencedRelation: "event_invitations"
      referencedColumns: ["wedding_id","household_id","event_id"]
    },{
      foreignKeyName: "rsvps_wedding_id_household_id_fkey"
      columns: ["wedding_id","household_id"]
isOneToOne: false
      referencedRelation: "households"
      referencedColumns: ["wedding_id","id"]
    },{
      foreignKeyName: "rsvps_wedding_id_invitation_id_fkey"
      columns: ["wedding_id","invitation_id"]
isOneToOne: false
      referencedRelation: "invitations"
      referencedColumns: ["wedding_id","id"]
    }
                  ]
                },"seating_assignments": {
                  Row: {
                    "assigned_at": string,"assigned_by": string | null,"guest_id": string,"id": string,"seat_number": number | null,"table_id": string,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "assigned_at"?: string,"assigned_by"?: string | null,"guest_id": string,"id"?: string,"seat_number"?: number | null,"table_id": string,"wedding_id": string
                  }
                  Update: {
                    "assigned_at"?: string,"assigned_by"?: string | null,"guest_id"?: string,"id"?: string,"seat_number"?: number | null,"table_id"?: string,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "seating_assignments_assigned_by_fkey"
      columns: ["assigned_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "seating_assignments_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "seating_assignments_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "seating_assignments_wedding_id_guest_id_fkey"
      columns: ["wedding_id","guest_id"]
isOneToOne: true
      referencedRelation: "guests"
      referencedColumns: ["wedding_id","id"]
    },{
      foreignKeyName: "seating_assignments_wedding_id_table_id_fkey"
      columns: ["wedding_id","table_id"]
isOneToOne: false
      referencedRelation: "seating_tables"
      referencedColumns: ["wedding_id","id"]
    }
                  ]
                },"seating_tables": {
                  Row: {
                    "archived_at": string | null,"capacity": number,"created_at": string,"event_id": string | null,"id": string,"name": string,"notes": string | null,"shape": string,"sort_order": number,"updated_at": string,"version": number,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"capacity": number,"created_at"?: string,"event_id"?: string | null,"id"?: string,"name": string,"notes"?: string | null,"shape": string,"sort_order"?: number,"updated_at"?: string,"version"?: number,"wedding_id": string
                  }
                  Update: {
                    "archived_at"?: string | null,"capacity"?: number,"created_at"?: string,"event_id"?: string | null,"id"?: string,"name"?: string,"notes"?: string | null,"shape"?: string,"sort_order"?: number,"updated_at"?: string,"version"?: number,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "seating_tables_wedding_event_fkey"
      columns: ["wedding_id","event_id"]
isOneToOne: false
      referencedRelation: "events"
      referencedColumns: ["wedding_id","id"]
    },{
      foreignKeyName: "seating_tables_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "seating_tables_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    }
                  ]
                },"security_audit_logs": {
                  Row: {
                    "action": string,"actor_id": string | null,"actor_kind": string,"id": string,"metadata": NonNullable<Json>,"occurred_at": string,"request_id": string | null,"target_resource_id": string | null,"target_user_id": string | null,"wedding_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id"?: string | null,"actor_kind": string,"id"?: string,"metadata"?: NonNullable<Json>,"occurred_at"?: string,"request_id"?: string | null,"target_resource_id"?: string | null,"target_user_id"?: string | null,"wedding_id"?: string | null
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string | null,"actor_kind"?: string,"id"?: string,"metadata"?: NonNullable<Json>,"occurred_at"?: string,"request_id"?: string | null,"target_resource_id"?: string | null,"target_user_id"?: string | null,"wedding_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "security_audit_logs_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "security_audit_logs_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    }
                  ]
                },"song_requests": {
                  Row: {
                    "archived_at": string | null,"artist": string,"created_at": string,"household_id": string,"id": string,"moderated_at": string | null,"moderated_by": string | null,"moderation_status": string,"requested_by": string,"title": string,"updated_at": string,"version": number,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"artist"?: string,"created_at"?: string,"household_id": string,"id"?: string,"moderated_at"?: string | null,"moderated_by"?: string | null,"moderation_status"?: string,"requested_by": string,"title": string,"updated_at"?: string,"version"?: number,"wedding_id": string
                  }
                  Update: {
                    "archived_at"?: string | null,"artist"?: string,"created_at"?: string,"household_id"?: string,"id"?: string,"moderated_at"?: string | null,"moderated_by"?: string | null,"moderation_status"?: string,"requested_by"?: string,"title"?: string,"updated_at"?: string,"version"?: number,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "song_requests_moderated_by_fkey"
      columns: ["moderated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "song_requests_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "song_requests_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "song_requests_wedding_id_household_id_fkey"
      columns: ["wedding_id","household_id"]
isOneToOne: true
      referencedRelation: "households"
      referencedColumns: ["wedding_id","id"]
    }
                  ]
                },"team_invitations": {
                  Row: {
                    "accepted_at": string | null,"accepted_by": string | null,"created_at": string,"email": string,"expires_at": string,"id": string,"invitation_kind": string,"invited_by": string | null,"invitee_name": string,"last_sent_at": string,"resend_count": number,"revoked_at": string | null,"revoked_by": string | null,"role": Database["public"]['Enums']["wedding_role"],"status": string,"updated_at": string,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"created_at"?: string,"email": string,"expires_at": string,"id"?: string,"invitation_kind"?: string,"invited_by"?: string | null,"invitee_name"?: string,"last_sent_at"?: string,"resend_count"?: number,"revoked_at"?: string | null,"revoked_by"?: string | null,"role": Database["public"]['Enums']["wedding_role"],"status"?: string,"updated_at"?: string,"wedding_id": string
                  }
                  Update: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"created_at"?: string,"email"?: string,"expires_at"?: string,"id"?: string,"invitation_kind"?: string,"invited_by"?: string | null,"invitee_name"?: string,"last_sent_at"?: string,"resend_count"?: number,"revoked_at"?: string | null,"revoked_by"?: string | null,"role"?: Database["public"]['Enums']["wedding_role"],"status"?: string,"updated_at"?: string,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "team_invitations_accepted_by_fkey"
      columns: ["accepted_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "team_invitations_invited_by_fkey"
      columns: ["invited_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "team_invitations_revoked_by_fkey"
      columns: ["revoked_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "team_invitations_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "team_invitations_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    }
                  ]
                },"website_content": {
                  Row: {
                    "content": NonNullable<Json>,"created_at": string,"published_at": string | null,"updated_at": string,"updated_by": string | null,"version": number,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "content": NonNullable<Json>,"created_at"?: string,"published_at"?: string | null,"updated_at"?: string,"updated_by"?: string | null,"version"?: number,"wedding_id": string
                  }
                  Update: {
                    "content"?: NonNullable<Json>,"created_at"?: string,"published_at"?: string | null,"updated_at"?: string,"updated_by"?: string | null,"version"?: number,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "website_content_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "website_content_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: true
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "website_content_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: true
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    }
                  ]
                },"wedding_members": {
                  Row: {
                    "created_at": string,"id": string,"invited_by": string | null,"revoked_at": string | null,"role": Database["public"]['Enums']["wedding_role"],"status": string,"updated_at": string,"user_id": string,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"invited_by"?: string | null,"revoked_at"?: string | null,"role": Database["public"]['Enums']["wedding_role"],"status"?: string,"updated_at"?: string,"user_id": string,"wedding_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"invited_by"?: string | null,"revoked_at"?: string | null,"role"?: Database["public"]['Enums']["wedding_role"],"status"?: string,"updated_at"?: string,"user_id"?: string,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "wedding_members_invited_by_fkey"
      columns: ["invited_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "wedding_members_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "wedding_members_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "wedding_members_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    }
                  ]
                },"wedding_settings": {
                  Row: {
                    "created_at": string,"guest_capacity": number | null,"is_public": boolean,"max_dietary_length": number,"max_message_length": number,"max_plus_one_name_length": number,"max_song_artist_length": number,"max_song_title_length": number,"reply_to_email": string | null,"reply_to_verified_at": string | null,"retention_days_after_wedding": number,"rsvp_deadline": string,"rsvp_editable_until": string,"updated_at": string,"updated_by": string | null,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"guest_capacity"?: number | null,"is_public"?: boolean,"max_dietary_length"?: number,"max_message_length"?: number,"max_plus_one_name_length"?: number,"max_song_artist_length"?: number,"max_song_title_length"?: number,"reply_to_email"?: string | null,"reply_to_verified_at"?: string | null,"retention_days_after_wedding"?: number,"rsvp_deadline": string,"rsvp_editable_until": string,"updated_at"?: string,"updated_by"?: string | null,"wedding_id": string
                  }
                  Update: {
                    "created_at"?: string,"guest_capacity"?: number | null,"is_public"?: boolean,"max_dietary_length"?: number,"max_message_length"?: number,"max_plus_one_name_length"?: number,"max_song_artist_length"?: number,"max_song_title_length"?: number,"reply_to_email"?: string | null,"reply_to_verified_at"?: string | null,"retention_days_after_wedding"?: number,"rsvp_deadline"?: string,"rsvp_editable_until"?: string,"updated_at"?: string,"updated_by"?: string | null,"wedding_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "wedding_settings_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "wedding_settings_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: true
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "wedding_settings_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: true
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    }
                  ]
                },"weddings": {
                  Row: {
                    "archived_at": string | null,"city": string,"country": string,"created_at": string,"custom_domain": string | null,"id": string,"monogram_one": string,"monogram_two": string,"partner_one_first_name": string,"partner_one_last_name": string,"partner_two_first_name": string,"partner_two_last_name": string,"region": string,"retention_delete_at": string | null,"slug": string,"time_zone": string,"time_zone_label": string,"updated_at": string,"updated_by": string | null,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"city": string,"country": string,"created_at"?: string,"custom_domain"?: string | null,"id"?: string,"monogram_one": string,"monogram_two": string,"partner_one_first_name": string,"partner_one_last_name"?: string,"partner_two_first_name": string,"partner_two_last_name"?: string,"region"?: string,"retention_delete_at"?: string | null,"slug": string,"time_zone"?: string,"time_zone_label"?: string,"updated_at"?: string,"updated_by"?: string | null,"version"?: number
                  }
                  Update: {
                    "archived_at"?: string | null,"city"?: string,"country"?: string,"created_at"?: string,"custom_domain"?: string | null,"id"?: string,"monogram_one"?: string,"monogram_two"?: string,"partner_one_first_name"?: string,"partner_one_last_name"?: string,"partner_two_first_name"?: string,"partner_two_last_name"?: string,"region"?: string,"retention_delete_at"?: string | null,"slug"?: string,"time_zone"?: string,"time_zone_label"?: string,"updated_at"?: string,"updated_by"?: string | null,"version"?: number
                  }
                  Relationships: [
                    
                  ]
                }
          }
          Views: {
            "v_dashboard_stats": {
                  Row: {
                    "attending_guests": number | null,"declined_guests": number | null,"guest_message_count": number | null,"seated_guests": number | null,"song_request_count": number | null,"total_guests": number | null,"total_households": number | null,"wedding_id": string
                  }
                  ComputedFields: never
                  Insert: {
                           "attending_guests"?: never,"declined_guests"?: never,"guest_message_count"?: never,"seated_guests"?: never,"song_request_count"?: never,"total_guests"?: never,"total_households"?: never,"wedding_id"?: string | null
                         }
                        Update: {
                           "attending_guests"?: never,"declined_guests"?: never,"guest_message_count"?: never,"seated_guests"?: never,"song_request_count"?: never,"total_guests"?: never,"total_households"?: never,"wedding_id"?: string | null
                         }
                        Relationships: [
                    
                  ]
                },"v_meal_summary": {
                  Row: {
                    "active": boolean,"category": string,"children_only": boolean,"description": string,"label": string,"meal_option_id": string,"selection_count": number | null,"sort_order": number,"wedding_id": string
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "meal_options_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "meal_options_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    }
                  ]
                },"v_song_request_counts": {
                  Row: {
                    "display_artist": string | null,"display_title": string | null,"normalized_artist": string | null,"normalized_title": string | null,"request_count": number | null,"wedding_id": string
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "song_requests_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "v_dashboard_stats"
      referencedColumns: ["wedding_id"]
    },{
      foreignKeyName: "song_requests_wedding_id_fkey"
      columns: ["wedding_id"]
isOneToOne: false
      referencedRelation: "weddings"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Functions: {
            "admin_update_guest_response_atomic":
{ Args: { "p_actor_name"?: string,"p_clear_meal"?: boolean,"p_dietary_restrictions"?: string,"p_event_id"?: string,"p_expected_revision"?: number,"p_guest_id": string,"p_meal_option_id"?: string,"p_request_id"?: string,"p_rsvp_status"?: string,"p_wedding_id": string }; Returns: Json
                           },
"archive_or_restore_guest":
{ Args: { "p_actor_name"?: string,"p_archive": boolean,"p_guest_id": string,"p_wedding_id": string }; Returns: Json
                           },
"assign_guest_seat_atomic":
{ Args: { "p_actor_name"?: string,"p_guest_id": string,"p_request_id"?: string,"p_seat_number"?: number,"p_table_id"?: string,"p_wedding_id": string }; Returns: Json
                           },
"bff_invitation_accept":
{ Args: { "p_full_name"?: string,"p_request_id"?: string,"p_token_hash": string,"p_user_email": string,"p_user_id": string }; Returns: Json
                           },
"bff_invitation_inspect":
{ Args: { "p_token_hash": string }; Returns: Json
                           },
"bff_invitation_issue_token":
{ Args: { "p_expires_at": string,"p_invitation_id": string,"p_token_hash": string }; Returns: Json
                           },
"bff_invitation_revoke_tokens":
{ Args: { "p_invitation_id": string }; Returns: number
                           },
"bff_mfa_recovery_request_create":
{ Args: { "p_reason"?: string,"p_request_id"?: string,"p_user_id": string }; Returns: Json
                           },
"bff_record_security_audit":
{ Args: { "p_action": string,"p_actor_id"?: string,"p_actor_kind": string,"p_actor_name"?: string,"p_metadata"?: Json,"p_request_id"?: string,"p_summary"?: string,"p_target_resource_id"?: string,"p_target_user_id"?: string,"p_wedding_id"?: string }; Returns: string
                           },
"bff_session_acquire_refresh_lease":
{ Args: { "p_expected_version": number,"p_lease_id": string,"p_lease_seconds"?: number,"p_session_id_hash": string }; Returns: Json
                           },
"bff_session_complete_refresh":
{ Args: { "p_aal": string,"p_access_token_ciphertext": string,"p_access_token_expires_at": string,"p_access_token_nonce": string,"p_csrf_token_hash": string,"p_expected_version": number,"p_idle_timeout_seconds"?: number,"p_key_version": number,"p_lease_id": string,"p_refresh_token_ciphertext": string,"p_refresh_token_nonce": string,"p_session_id_hash": string }; Returns: Json
                           },
"bff_session_create":
{ Args: { "p_aal": string,"p_absolute_lifetime_seconds"?: number,"p_access_token_ciphertext": string,"p_access_token_expires_at": string,"p_access_token_nonce": string,"p_csrf_token_hash": string,"p_idle_timeout_seconds"?: number,"p_key_version": number,"p_max_active_sessions"?: number,"p_refresh_token_ciphertext": string,"p_refresh_token_nonce": string,"p_session_id_hash": string,"p_supabase_session_id": string,"p_user_id": string }; Returns: Json
                           },
"bff_session_elevate_aal2":
{ Args: { "p_access_token_ciphertext": string,"p_access_token_expires_at": string,"p_access_token_nonce": string,"p_idle_timeout_seconds"?: number,"p_key_version": number,"p_new_csrf_token_hash": string,"p_new_session_id_hash": string,"p_old_session_id_hash": string,"p_refresh_token_ciphertext": string,"p_refresh_token_nonce": string,"p_supabase_session_id": string }; Returns: Json
                           },
"bff_session_get":
{ Args: { "p_session_id_hash": string }; Returns: Json
                           },
"bff_session_purge_expired":
{ Args: { "p_retention_hours"?: number }; Returns: number
                           },
"bff_session_release_refresh_lease":
{ Args: { "p_lease_id": string,"p_revoke_reason"?: string,"p_session_id_hash": string }; Returns: Json
                           },
"bff_session_revoke":
{ Args: { "p_reason"?: string,"p_session_id_hash": string }; Returns: Json
                           },
"bff_session_revoke_user":
{ Args: { "p_reason"?: string,"p_user_id": string }; Returns: number
                           },
"bff_session_rotate_id":
{ Args: { "p_new_aal": string,"p_new_csrf_token_hash": string,"p_new_session_id_hash": string,"p_old_session_id_hash": string }; Returns: Json
                           },
"bff_session_set_active_wedding":
{ Args: { "p_session_id_hash": string,"p_wedding_id": string }; Returns: Json
                           },
"bff_session_touch":
{ Args: { "p_idle_timeout_seconds"?: number,"p_session_id_hash": string }; Returns: Json
                           },
"bulk_assign_seating_atomic":
{ Args: { "p_actor_name"?: string,"p_guest_ids": (string)[],"p_request_id"?: string,"p_table_id": string,"p_wedding_id": string }; Returns: Json
                           },
"cancel_scheduled_communication":
{ Args: { "p_actor_name"?: string,"p_request_id"?: string,"p_target_id": string,"p_wedding_id": string }; Returns: Json
                           },
"claim_due_email_jobs":
{ Args: { "p_batch_size"?: number,"p_lease_seconds"?: number,"p_wedding_id"?: string,"p_worker_id": string }; Returns: Json
                           },
"complete_email_job_attempt":
{ Args: { "p_delivery_id": string,"p_error_reason"?: string,"p_failure_code"?: string,"p_fencing_token": number,"p_next_retry_at"?: string,"p_next_status": string,"p_provider_message_id"?: string,"p_provider_mode"?: string }; Returns: Json
                           },
"create_guest_import_preview_record":
{ Args: { "p_duplicate_rows": number,"p_file_name": string,"p_invalid_rows": number,"p_payload_hash": string,"p_total_rows": number,"p_valid_rows": number,"p_wedding_id": string }; Returns: Json
                           },
"create_guests_with_household":
{ Args: { "p_actor_name"?: string,"p_guests": Json,"p_household_id": string,"p_household_name": string,"p_household_salutation": string,"p_plus_one_allowed": boolean,"p_tags": (string)[],"p_wedding_id": string }; Returns: Json
                           },
"create_household_invitation":
{ Args: { "p_actor_name"?: string,"p_expires_at": string,"p_household_id": string,"p_invitation_id"?: string,"p_key_version": number,"p_token_ciphertext_b64": string,"p_token_hash_hex": string,"p_token_nonce_b64": string,"p_wedding_id": string }; Returns: Json
                           },
"create_meal_option_atomic":
{ Args: { "p_actor_name"?: string,"p_category"?: string,"p_children_only"?: boolean,"p_description"?: string,"p_label": string,"p_request_id"?: string,"p_wedding_id": string }; Returns: Json
                           },
"create_seating_table_atomic":
{ Args: { "p_actor_name"?: string,"p_capacity": number,"p_event_id"?: string,"p_name": string,"p_notes"?: string,"p_request_id"?: string,"p_shape"?: string,"p_wedding_id": string }; Returns: Json
                           },
"delete_guest_message_atomic":
{ Args: { "p_actor_name"?: string,"p_expected_version"?: number,"p_message_id": string,"p_request_id"?: string,"p_wedding_id": string }; Returns: Json
                           },
"delete_meal_option_atomic":
{ Args: { "p_actor_name"?: string,"p_meal_option_id": string,"p_reassign_mode"?: string,"p_reassign_to_id"?: string,"p_request_id"?: string,"p_wedding_id": string }; Returns: Json
                           },
"delete_seating_table_atomic":
{ Args: { "p_actor_name"?: string,"p_expected_version"?: number,"p_request_id"?: string,"p_table_id": string,"p_wedding_id": string }; Returns: Json
                           },
"delete_song_request_atomic":
{ Args: { "p_actor_name"?: string,"p_expected_version"?: number,"p_request_id"?: string,"p_song_id": string,"p_wedding_id": string }; Returns: Json
                           },
"enqueue_communication_batch":
{ Args: { "p_actor_name"?: string,"p_audience": string,"p_idempotency_prefix": string,"p_kind": string,"p_provider_mode"?: string,"p_recipients": Json,"p_render_context"?: Json,"p_reply_to_email"?: string,"p_request_id"?: string,"p_scheduled_for"?: string,"p_subject": string,"p_wedding_id": string }; Returns: Json
                           },
"enqueue_rsvp_confirmation_outbox":
{ Args: { "p_business_event_ref"?: string,"p_household_id": string,"p_idempotency_key": string,"p_invitation_id": string,"p_kind": string,"p_provider_mode"?: string,"p_recipient_email": string,"p_render_context"?: Json,"p_subject": string,"p_wedding_id": string }; Returns: Json
                           },
"execute_guest_import_atomic":
{ Args: { "p_actor_name"?: string,"p_allow_same_name_duplicates"?: boolean,"p_expected_snapshot_fingerprint"?: string,"p_failed_rows"?: number,"p_file_name"?: string,"p_idempotency_key": string,"p_payload_hash": string,"p_preview_id"?: string,"p_request_id"?: string,"p_rows": Json,"p_skipped_rows"?: number,"p_total_rows"?: number,"p_wedding_id": string }; Returns: Json
                           },
"get_public_wedding_site":
{ Args: { "p_slug": string }; Returns: Json
                           },
"guest_invitation_mark_opened":
{ Args: { "p_session_id_hash_hex": string }; Returns: Json
                           },
"guest_session_revoke":
{ Args: { "p_reason"?: string,"p_session_id_hash_hex": string }; Returns: Json
                           },
"guest_session_validate":
{ Args: { "p_session_id_hash_hex": string }; Returns: Json
                           },
"guest_submit_rsvp_atomic":
{ Args: { "p_event_id"?: string,"p_expected_revision"?: number,"p_idempotency_key"?: string,"p_message"?: string,"p_plus_one"?: Json,"p_request_hash_hex"?: string,"p_request_id"?: string,"p_responses": Json,"p_session_id_hash_hex": string,"p_song"?: Json }; Returns: Json
                           },
"guest_verify_invitation_and_create_session":
{ Args: { "p_csrf_token_hash_hex": string,"p_session_id_hash_hex": string,"p_session_ttl_seconds"?: number,"p_token_hash_hex": string }; Returns: Json
                           },
"lift_wedding_suppression":
{ Args: { "p_actor_name"?: string,"p_email": string,"p_wedding_id": string }; Returns: Json
                           },
"list_guest_import_runs":
{ Args: { "p_limit"?: number,"p_wedding_id": string }; Returns: Json
                           },
"list_wedding_suppressions":
{ Args: { "p_wedding_id": string }; Returns: Json
                           },
"moderate_song_request_atomic":
{ Args: { "p_actor_name"?: string,"p_archived"?: boolean,"p_expected_version"?: number,"p_moderation_status"?: string,"p_request_id"?: string,"p_song_id": string,"p_wedding_id": string }; Returns: Json
                           },
"move_guest_to_household":
{ Args: { "p_actor_name"?: string,"p_guest_id": string,"p_make_primary"?: boolean,"p_target_household_id": string,"p_wedding_id": string }; Returns: Json
                           },
"reassign_and_delete_meal_option":
{ Args: { "p_clear_selections"?: boolean,"p_meal_option_id": string,"p_reassign_to"?: string,"p_wedding_id": string }; Returns: number
                           },
"record_data_export_audit":
{ Args: { "p_actor_name"?: string,"p_file_name": string,"p_filters"?: Json,"p_format": string,"p_report_key": string,"p_request_id"?: string,"p_row_count": number,"p_wedding_id": string }; Returns: Json
                           },
"record_invitation_delivery":
{ Args: { "p_actor_name"?: string,"p_delivery_mode": string,"p_invitation_id": string,"p_succeeded": boolean,"p_summary": string,"p_wedding_id": string }; Returns: Json
                           },
"record_resend_webhook_event":
{ Args: { "p_event_timestamp": string,"p_event_type": string,"p_failure_reason"?: string,"p_provider_message_id": string,"p_svix_id": string }; Returns: Json
                           },
"reorder_meal_options_atomic":
{ Args: { "p_actor_name"?: string,"p_ordered_ids": (string)[],"p_request_id"?: string,"p_wedding_id": string }; Returns: Json
                           },
"retrieve_invitation_credential":
{ Args: { "p_actor_name"?: string,"p_invitation_id": string,"p_wedding_id": string }; Returns: Json
                           },
"retry_failed_communication":
{ Args: { "p_actor_name"?: string,"p_delivery_id": string,"p_request_id"?: string,"p_wedding_id": string }; Returns: Json
                           },
"revoke_household_invitation":
{ Args: { "p_actor_name"?: string,"p_invitation_id": string,"p_reason"?: string,"p_wedding_id": string }; Returns: Json
                           },
"rotate_household_invitation":
{ Args: { "p_actor_name"?: string,"p_expires_at": string,"p_invitation_id": string,"p_key_version": number,"p_new_invitation_id"?: string,"p_reason"?: string,"p_token_ciphertext_b64": string,"p_token_hash_hex": string,"p_token_nonce_b64": string,"p_wedding_id": string }; Returns: Json
                           },
"set_household_plus_one":
{ Args: { "p_allowed": boolean,"p_household_id": string,"p_wedding_id": string }; Returns: Json
                           },
"set_household_primary_contact":
{ Args: { "p_actor_name"?: string,"p_guest_id": string,"p_household_id": string,"p_wedding_id": string }; Returns: Json
                           },
"studio_mfa_recovery_complete":
{ Args: { "p_request_id"?: string,"p_resolution_notes": string,"p_reviewed_by": string,"p_ticket_id": string }; Returns: Json
                           },
"studio_mfa_recovery_get_ticket":
{ Args: { "p_ticket_id": string }; Returns: Json
                           },
"studio_provision_begin":
{ Args: { "p_city": string,"p_country": string,"p_expires_at": string,"p_idempotency_key": string,"p_owner_email": string,"p_owner_name": string,"p_partner_one_first_name": string,"p_partner_one_last_name": string,"p_partner_two_first_name": string,"p_partner_two_last_name": string,"p_region": string,"p_rsvp_deadline": string,"p_rsvp_editable_until": string,"p_slug": string,"p_time_zone": string,"p_time_zone_label": string,"p_token_hash": string }; Returns: Json
                           },
"studio_provision_compensate":
{ Args: { "p_error_summary": string,"p_operation_id": string,"p_request_id"?: string }; Returns: Json
                           },
"studio_provision_complete":
{ Args: { "p_operation_id": string,"p_owner_user_id"?: string,"p_request_id"?: string }; Returns: Json
                           },
"update_guest_message_state_atomic":
{ Args: { "p_actor_name"?: string,"p_archived"?: boolean,"p_expected_version"?: number,"p_message_id": string,"p_read"?: boolean,"p_request_id"?: string,"p_wedding_id": string }; Returns: Json
                           },
"update_meal_option_atomic":
{ Args: { "p_active"?: boolean,"p_actor_name"?: string,"p_category"?: string,"p_children_only"?: boolean,"p_description"?: string,"p_expected_version"?: number,"p_label"?: string,"p_meal_option_id": string,"p_request_id"?: string,"p_wedding_id": string }; Returns: Json
                           },
"update_seating_table_atomic":
{ Args: { "p_actor_name"?: string,"p_capacity"?: number,"p_clear_notes"?: boolean,"p_expected_version"?: number,"p_name"?: string,"p_notes"?: string,"p_request_id"?: string,"p_shape"?: string,"p_sort_order"?: number,"p_table_id": string,"p_wedding_id": string }; Returns: Json
                           },
"update_wedding_settings_atomic":
{ Args: { "p_actor_name"?: string,"p_city": string,"p_content"?: Json,"p_country": string,"p_events"?: Json,"p_guest_capacity": number,"p_is_public"?: boolean,"p_partner_one_first_name": string,"p_partner_one_last_name": string,"p_partner_two_first_name": string,"p_partner_two_last_name": string,"p_region": string,"p_reply_to_email"?: string,"p_rsvp_deadline": string,"p_rsvp_editable_until": string,"p_time_zone": string,"p_time_zone_label": string,"p_wedding_id": string }; Returns: Json
                           },
"upsert_wedding_email_template":
{ Args: { "p_actor_name"?: string,"p_body_template": string,"p_kind": string,"p_request_id"?: string,"p_subject_template": string,"p_wedding_id": string }; Returns: Json
                           }
          }
          Enums: {
            "wedding_role": "owner"|"partner"|"planner"|"coordinator"|"viewer"
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            "wedding_role": ["owner", "partner", "planner", "coordinator", "viewer"]
          }
        }
} as const

-- Cover every foreign key reported by Supabase's first performance advisor pass.
create index if not exists agrohub_ai_analyses_corrected_by_idx on public.agrohub_ai_analyses(corrected_by);
create index if not exists agrohub_ai_analyses_farm_id_idx on public.agrohub_ai_analyses(farm_id);
create index if not exists agrohub_ai_analyses_occurrence_id_idx on public.agrohub_ai_analyses(occurrence_id);
create index if not exists agrohub_ai_analyses_user_id_idx on public.agrohub_ai_analyses(user_id);
create index if not exists agrohub_ai_analysis_photos_photo_id_idx on public.agrohub_ai_analysis_photos(photo_id);
create index if not exists agrohub_assignments_assigned_by_idx on public.agrohub_assignments(assigned_by);
create index if not exists agrohub_assistant_conversations_farm_id_idx on public.agrohub_assistant_conversations(farm_id);
create index if not exists agrohub_assistant_conversations_field_id_idx on public.agrohub_assistant_conversations(field_id);
create index if not exists agrohub_audit_user_id_idx on public.agrohub_audit(user_id);
create index if not exists agrohub_occurrences_user_id_idx on public.agrohub_occurrences(user_id);
create index if not exists agrohub_photos_uploaded_by_idx on public.agrohub_photos(uploaded_by);
create index if not exists agrohub_treatments_executed_by_idx on public.agrohub_treatments(executed_by);
create index if not exists agrohub_treatments_occurrence_id_idx on public.agrohub_treatments(occurrence_id);
create index if not exists agrohub_treatments_planned_by_idx on public.agrohub_treatments(planned_by);

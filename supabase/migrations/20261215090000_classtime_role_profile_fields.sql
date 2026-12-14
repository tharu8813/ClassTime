-- ClassTime: role profile fields edited in 계정 관리 on the ClassTime website (2026-12-15 user decision).
-- Students: school, grade, class, number. Teachers: school/organization, subject, introduction.
-- All columns are nullable and start empty (no backfill). The owner edits them through the existing
-- profiles_update_own policy (own row + live session) and the column grant below. Which fields a role
-- may change is decided by the Worker (PATCH /v1/me/profile); the database only bounds the values.
-- Nothing here is shown to other users.

alter table public.profiles
  add column if not exists school_name text,
  add column if not exists grade_level smallint,
  add column if not exists class_name text,
  add column if not exists student_number smallint,
  add column if not exists subject text,
  add column if not exists bio text;

alter table public.profiles
  add constraint profile_school_name_format
    check (school_name is null or (length(school_name) between 1 and 100 and school_name !~ '[[:cntrl:]]')),
  add constraint profile_grade_level_range
    check (grade_level is null or grade_level between 1 and 12),
  add constraint profile_class_name_format
    check (class_name is null or (length(class_name) between 1 and 20 and class_name !~ '[[:cntrl:]]')),
  add constraint profile_student_number_range
    check (student_number is null or student_number between 1 and 999),
  add constraint profile_subject_format
    check (subject is null or (length(subject) between 1 and 60 and subject !~ '[[:cntrl:]]')),
  -- Line breaks are allowed in the introduction; other control characters are not.
  add constraint profile_bio_format
    check (bio is null or (length(bio) <= 500 and bio !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'));

grant update (school_name, grade_level, class_name, student_number, subject, bio) on public.profiles to authenticated;

comment on column public.profiles.school_name is 'Owner-entered school or organization (student and teacher). Not verified.';
comment on column public.profiles.grade_level is 'Student only (Worker enforces): grade 1-12.';
comment on column public.profiles.class_name is 'Student only (Worker enforces): class label, e.g. 3 or A.';
comment on column public.profiles.student_number is 'Student only (Worker enforces): number in class 1-999.';
comment on column public.profiles.subject is 'Teacher only (Worker enforces): subject taught.';
comment on column public.profiles.bio is 'Teacher only (Worker enforces): short introduction, up to 500 characters.';

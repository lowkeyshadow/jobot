-- Add skill proficiency metadata and separate learning skills list to interests and candidate profiles

ALTER TABLE user_interests ADD COLUMN learning_skills_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE user_interests ADD COLUMN skill_proficiencies_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE candidate_profiles ADD COLUMN learning_skills_json TEXT NOT NULL DEFAULT '[]';

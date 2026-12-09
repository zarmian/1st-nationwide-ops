-- Shifts and callouts added automatically — by the 9am static-shift check
-- (from FastField rounds nobody recorded a shift for) or the Claude
-- connector's add_static_shift / add_callout — highlighted until someone
-- checks them. And the 9am check's switch and last result on the daily-check
-- settings row. Additive: nullable columns, and one with a default.
ALTER TABLE "Job" ADD COLUMN "autoAddedBy" TEXT;
ALTER TABLE "Job" ADD COLUMN "autoAddedCheckedAt" TIMESTAMP(3);
ALTER TABLE "Shift" ADD COLUMN "autoAddedBy" TEXT;
ALTER TABLE "Shift" ADD COLUMN "autoAddedCheckedAt" TIMESTAMP(3);
ALTER TABLE "DailyCheckSettings" ADD COLUMN "staticShiftsOn" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "DailyCheckSettings" ADD COLUMN "staticShiftsRanAt" TIMESTAMP(3);
ALTER TABLE "DailyCheckSettings" ADD COLUMN "staticShiftsResult" JSONB;

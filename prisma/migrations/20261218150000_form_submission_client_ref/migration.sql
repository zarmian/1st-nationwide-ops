-- The report form's own reference for each report (made on the phone, sent
-- with every try), so a report sent again after the signal dropped mid-reply
-- is recognised instead of being saved twice.
ALTER TABLE "FormSubmission" ADD COLUMN "clientRef" TEXT;

CREATE UNIQUE INDEX "FormSubmission_clientRef_key" ON "FormSubmission"("clientRef");

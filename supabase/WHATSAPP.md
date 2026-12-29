# WhatsApp booking (Meta Cloud API)

1. Apply `nivara-backend.patch`, then this patch. Run the migrations on Supabase.
2. Run `trial_clinic.sql` and copy the clinic id.
3. At developers.facebook.com create a Business app and add WhatsApp. In API Setup add up to 5
   recipient numbers, and note the Phone number ID. Copy the App Secret from App settings > Basic.
4. In Render > Environment add: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, WHATSAPP_APP_SECRET,
   WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_CLINIC_ID, WHATSAPP_VERIFY_TOKEN (any long random text).
5. After deploy, in WhatsApp > Configuration set the callback URL to
   https://nivara-test.onrender.com/api/whatsapp/webhook with the same verify token,
   and subscribe to the `messages` field.
6. Send "Hi" to the test number from a verified phone.

The token on the API Setup page is temporary (about a day). Create a System User token for longer use.

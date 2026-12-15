-- Apply only to the Medlive Admin Control Plane production Supabase project.
-- Keep the broker role NOLOGIN. Permit the postgres operator role to SET ROLE
-- for controlled privilege verification without enabling broker login.

grant medlive_key_broker to postgres with set true;

-- JCN SMART SUPPORT
-- STEP 2.6C.1
-- REVIEW ONLY - NOT FOR PRODUCTION INSTALLATION.

BEGIN;

ALTER TABLE public.jcn_support_settings
ADD COLUMN settings_version bigint NOT NULL DEFAULT 0
CHECK (settings_version >= 0);


-- Server-only admin settings RPC.
--
-- Read:
--   expected version and all configuration fields NULL.
--
-- Update:
--   expected version and all configuration fields required.
--
-- Admin access is independent of the enabled setting.
-- Never trust a role supplied by the browser.

CREATE FUNCTION public.jcn_support_admin_settings_v1(
    p_admin_id text,
    p_session_id text,
    p_expected_version bigint,
    p_enabled boolean,
    p_mode text,
    p_handover_seconds integer,
    p_heartbeat_seconds integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE

    s public.jcn_support_settings%ROWTYPE;

    v_read_only boolean;

    v_now timestamptz;

BEGIN

    IF p_admin_id IS NULL
       OR length(btrim(p_admin_id))
          NOT BETWEEN 1 AND 128
       OR p_session_id IS NULL
       OR length(btrim(p_session_id))
          NOT BETWEEN 1 AND 128 THEN

        RETURN NULL;

    END IF;

    v_read_only :=

        p_expected_version IS NULL
        AND p_enabled IS NULL
        AND p_mode IS NULL
        AND p_handover_seconds IS NULL
        AND p_heartbeat_seconds IS NULL;

    -- Lock settings before checking account and session.
    -- This follows the existing support lock order.

    IF v_read_only THEN

        SELECT *
        INTO s
        FROM public.jcn_support_settings
        WHERE id = 1
        FOR SHARE;

    ELSE

        SELECT *
        INTO s
        FROM public.jcn_support_settings
        WHERE id = 1
        FOR UPDATE;

    END IF;

    IF NOT FOUND THEN

        RETURN NULL;

    END IF;

    v_now := clock_timestamp();

    -- Do not use staff_session_v1 here because that
    -- helper intentionally requires enabled = true.
    --
    -- Settings must remain accessible while disabled.

    PERFORM 1

    FROM public.admin_users a

    JOIN public.staff_presence_sessions ps
      ON ps.staff_id::text = a.id::text

    WHERE a.id::text = p_admin_id

      AND a.role::text = 'admin'

      AND a.status::text = 'active'

      AND ps.id::text = p_session_id

      AND ps.logout_at IS NULL

      AND ps.expires_at > v_now

      AND ps.last_seen_at <= v_now

      AND ps.last_seen_at >
          v_now - make_interval(
              secs => s.heartbeat_timeout_seconds
          )

    FOR SHARE OF a, ps;

    IF NOT FOUND THEN

        RETURN NULL;

    END IF;

    IF NOT v_read_only THEN

        IF p_expected_version IS NULL
           OR p_expected_version < 0
           OR p_enabled IS NULL
           OR p_mode IS NULL
           OR p_mode NOT IN (
               'hybrid',
               'ai_only',
               'human_only',
               'manual_takeover'
           )
           OR p_handover_seconds IS NULL
           OR p_handover_seconds NOT BETWEEN 15 AND 300
           OR p_heartbeat_seconds IS NULL
           OR p_heartbeat_seconds NOT BETWEEN 60 AND 600 THEN

            RETURN jsonb_build_object(
                'outcome', 'INVALID_INPUT'
            );

        END IF;

        -- Avoid silently overwriting settings saved
        -- by another administrator.

        IF s.settings_version <> p_expected_version THEN

            RETURN jsonb_build_object(
                'outcome', 'STATE_CONFLICT'
            );

        END IF;

        UPDATE public.jcn_support_settings

        SET enabled = p_enabled,

            mode = p_mode,

            handover_timeout_seconds =
                p_handover_seconds,

            heartbeat_timeout_seconds =
                p_heartbeat_seconds,

            settings_version =
                settings_version + 1,

            updated_by = p_admin_id,

            updated_at = clock_timestamp()

        WHERE id = 1

        RETURNING * INTO s;

    END IF;

    -- Explicit public settings fields only.

    RETURN jsonb_build_object(

        'outcome', 'OK',

        'enabled', s.enabled,

        'mode', s.mode,

        'handover_timeout_seconds',
            s.handover_timeout_seconds,

        'heartbeat_timeout_seconds',
            s.heartbeat_timeout_seconds,

        'settings_version',
            s.settings_version,

        'updated_at', s.updated_at,

        'updated_by', s.updated_by
    );

END;
$function$;


REVOKE ALL ON FUNCTION
public.jcn_support_admin_settings_v1(
    text, text, bigint, boolean, text, integer, integer
)
FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION
public.jcn_support_admin_settings_v1(
    text, text, bigint, boolean, text, integer, integer
)
TO service_role;


COMMIT;
-- JCN SMART SUPPORT
-- STEP 2.3F.4B
-- REVIEW ONLY - DO NOT INSTALL IN PRODUCTION.

BEGIN;

CREATE TABLE public.jcn_support_worker_checkpoint (

    id smallint PRIMARY KEY
        DEFAULT 1 CHECK (id = 1),

    scan_cursor uuid,

    lease_token uuid,

    lease_expires_at timestamptz,

    next_run_at timestamptz
        NOT NULL DEFAULT '-infinity',

    consecutive_failures integer
        NOT NULL DEFAULT 0
        CHECK (
            consecutive_failures BETWEEN 0 AND 6
        ),

    last_started_at timestamptz,

    last_finished_at timestamptz,

    last_outcome text
        CHECK (
            last_outcome IN ('success', 'failure')
        ),

    CHECK (
        (lease_token IS NULL) =
        (lease_expires_at IS NULL)
    )
);

INSERT INTO public.jcn_support_worker_checkpoint (
    id
)
VALUES (1);

ALTER TABLE public.jcn_support_worker_checkpoint
ENABLE ROW LEVEL SECURITY;

REVOKE ALL
ON public.jcn_support_worker_checkpoint
FROM PUBLIC, anon, authenticated;

GRANT SELECT, UPDATE
ON public.jcn_support_worker_checkpoint
TO service_role;


-- Acquire an exclusive scheduler lease.
-- Database state survives application restarts.

CREATE FUNCTION public.jcn_support_worker_acquire_v1()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE

    w public.jcn_support_worker_checkpoint%ROWTYPE;

    v_now timestamptz;

BEGIN

    -- The database feature setting must be enabled.

    PERFORM 1
    FROM public.jcn_support_settings
    WHERE id = 1
      AND enabled = true
    FOR SHARE;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    -- Serialize scheduler ownership changes.

    SELECT *
    INTO w
    FROM public.jcn_support_worker_checkpoint
    WHERE id = 1
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    v_now := clock_timestamp();

    IF w.next_run_at > v_now THEN
        RETURN NULL;
    END IF;

    IF w.lease_token IS NOT NULL
       AND w.lease_expires_at > v_now THEN

        RETURN NULL;

    END IF;

    UPDATE public.jcn_support_worker_checkpoint
    SET
        lease_token = gen_random_uuid(),

        lease_expires_at =
            v_now + interval '180 seconds',

        last_started_at = v_now

    WHERE id = 1
    RETURNING * INTO w;

    -- Server-only credentials.

    RETURN jsonb_build_object(

        'lease_token', w.lease_token,

        'expires_at', w.lease_expires_at,

        'scan_cursor', w.scan_cursor,

        'consecutive_failures',
            w.consecutive_failures
    );

END;
$function$;


-- Finish a worker batch using its current lease.
--
-- Successful batch:
--   Advance the scan cursor or finish the sweep.
--
-- Failed batch:
--   Preserve the cursor and apply retry backoff.
--
-- Expired or replaced leases cannot save progress.

CREATE FUNCTION public.jcn_support_worker_finish_v1(

    p_lease_token uuid,

    p_success boolean,

    p_next_cursor uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE

    w public.jcn_support_worker_checkpoint%ROWTYPE;

    v_now timestamptz;

    v_failures integer;

    v_delay integer;

BEGIN

    IF p_lease_token IS NULL
       OR p_success IS NULL THEN

        RETURN NULL;

    END IF;

    -- Failed batches must never advance the cursor.

    IF NOT p_success
       AND p_next_cursor IS NOT NULL THEN

        RETURN NULL;

    END IF;

    SELECT *
    INTO w
    FROM public.jcn_support_worker_checkpoint
    WHERE id = 1
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    v_now := clock_timestamp();

    IF w.lease_token
           IS DISTINCT FROM p_lease_token

       OR w.lease_expires_at IS NULL

       OR w.lease_expires_at <= v_now THEN

        RETURN NULL;

    END IF;

    -- Reject backwards or non-advancing cursors.
    -- NULL is valid when a sweep is complete.

    IF p_success

       AND p_next_cursor IS NOT NULL

       AND w.scan_cursor IS NOT NULL

       AND p_next_cursor <= w.scan_cursor THEN

        RETURN NULL;

    END IF;

    IF p_success THEN

        v_failures := 0;
        v_delay := 5;

    ELSE

        v_failures := least(
            w.consecutive_failures + 1,
            6
        );

        v_delay := least(

            60,

            5 * power(
                2,
                v_failures
            )::integer
        );

    END IF;

    -- Permit a valid worker to release its lease
    -- even if support was disabled during the run.

    UPDATE public.jcn_support_worker_checkpoint

    SET

        scan_cursor = CASE

            WHEN p_success
            THEN p_next_cursor

            ELSE w.scan_cursor

        END,

        lease_token = NULL,

        lease_expires_at = NULL,

        consecutive_failures = v_failures,

        next_run_at =
            v_now +
            make_interval(secs => v_delay),

        last_finished_at = v_now,

        last_outcome = CASE

            WHEN p_success
            THEN 'success'

            ELSE 'failure'

        END

    WHERE id = 1
    RETURNING * INTO w;

    RETURN jsonb_build_object(

        'scan_cursor', w.scan_cursor,

        'next_run_at', w.next_run_at,

        'consecutive_failures',
            w.consecutive_failures,

        'outcome', w.last_outcome
    );

END;
$function$;


REVOKE ALL ON FUNCTION
    public.jcn_support_worker_acquire_v1(),
    public.jcn_support_worker_finish_v1(
        uuid, boolean, uuid
    )
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.jcn_support_worker_acquire_v1(),
    public.jcn_support_worker_finish_v1(
        uuid, boolean, uuid
    )
TO service_role;

COMMIT;
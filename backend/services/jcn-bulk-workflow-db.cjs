
'use strict';

const fs = require('node:fs');
const tls = require('node:tls');

const HOST = 'aws-1-ap-northeast-1.pooler.supabase.com';
const REF = 'wxnhqntrydzzwzwrqghk';
const MAIN = `https://${REF}.supabase.co`;

const ROLES = Object.freeze({
    checkout: {
        login: 'jcn_bulk_checkout_login_v1',
        role: 'jcn_bulk_checkout_caller_v1',
        password: 'JCN_BULK_CHECKOUT_DB_PASSWORD'
    },
    staff: {
        login: 'jcn_bulk_staff_login_v1',
        role: 'jcn_bulk_staff_caller_v1',
        password: 'JCN_BULK_STAFF_DB_PASSWORD'
    }
});

const RPC = Object.freeze({
    bulk_commercial_readiness: {type:'checkout',sql:'SELECT jcn_order_private.bulk_commercial_readiness_gateway_v1() AS data',args:[],json:[]},
    bulk_logistics: {type:'staff',sql:'SELECT jcn_order_private.bulk_logistics_gateway_v1($1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::jsonb) AS data',args:['p_order_id','p_actor_id','p_actor_kind','p_action','p_tracking_number','p_snapshot'],json:[5]},
    'bulk_refund_authorize': {type:'staff',sql:'SELECT jcn_order_private.bulk_refund_authorize_gateway_v1($1::uuid,$2::uuid) AS data',args:['p_order_id','p_actor_id'],json:[]},
    'bulk_refund_finalize': {type:'staff',sql:'SELECT jcn_order_private.bulk_refund_finalize_gateway_v1($1::uuid,$2::uuid) AS data',args:['p_order_id','p_actor_id'],json:[]},
    'bulk_refund_inventory': {type:'staff',sql:'SELECT jcn_order_private.bulk_refund_inventory_gateway_v1($1::uuid,$2::uuid,$3::text,$4::jsonb,$5::jsonb) AS data',args:['p_order_id','p_actor_id','p_disposition','p_expected_items','p_checked'],json:[3,4]},
    'jcn_order_private.bulk_customer_summary_gateway_v1': {
        type: 'checkout',
        sql: 'SELECT jcn_order_private.bulk_customer_summary_gateway_v1($1::uuid,$2::uuid) AS data',
        args: ['p_order_id','p_customer_id'], json: []
    },
    'jcn_order_private.bulk_pending_colors_gateway_v1': {
        type: 'staff',
        sql: 'SELECT jcn_order_private.bulk_pending_colors_gateway_v1($1::uuid) AS data',
        args: ['p_actor_id'],
        json: []
    },

    'jcn_order_private.bulk_customer_cancel_gateway_v1': {
        type: 'checkout',
        sql: 'SELECT jcn_order_private.bulk_customer_cancel_gateway_v1($1::uuid,$2::uuid) AS data',
        args: ['p_order_id','p_customer_id'],
        json: []
    },

    'jcn_order_private.bulk_admin_expire_gateway_v1': {
        type: 'staff',
        sql: 'SELECT jcn_order_private.bulk_admin_expire_gateway_v1($1::uuid,$2::uuid) AS data',
        args: ['p_order_id','p_actor_id'],
        json: []
    },

    'public.jcn_bulk_production_commit_v1': {
        type: 'checkout',
        sql: 'SELECT jcn_order_private.bulk_checkout_gateway_v1($1::uuid,$2::uuid,$3::integer,$4::uuid,$5::jsonb,$6::jsonb,$7::jsonb) AS data',
        args: ['p_customer_id','p_review_id','p_version','p_request_id','p_expected_design','p_expected_address','p_payload'],
        json: [4,5,6]
    },
    'jcn_order_private.bulk_confirm_colors_v1': {
        type: 'staff',
        sql: 'SELECT jcn_order_private.bulk_color_gateway_v1($1::uuid,$2::uuid,$3::jsonb,$4::jsonb) AS data',
        args: ['p_order_id','p_actor_id','p_expected_items','p_checked'],
        json: [2,3]
    },
    'jcn_order_private.bulk_b51_staff_action_v1': {
        type: 'staff',
        sql: 'SELECT jcn_order_private.bulk_staff_gateway_v1($1::uuid,$2::uuid,$3::text,$4::integer,$5::text,$6::jsonb) AS data',
        args: ['p_order_id','p_actor_id','p_action','p_revision','p_key','p_checked'],
        json: [5]
    }
});

const PREPAYMENT_RPC = new Set([
    'jcn_order_private.bulk_customer_summary_gateway_v1',
    'jcn_order_private.bulk_pending_colors_gateway_v1',
    'jcn_order_private.bulk_customer_cancel_gateway_v1',
    'jcn_order_private.bulk_admin_expire_gateway_v1',
    'public.jcn_bulk_production_commit_v1',
    'jcn_order_private.bulk_confirm_colors_v1'
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const fail = () => Error('Workflow database unavailable; verify current order before retrying.');

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);

const isId = x => typeof x === 'string' && UUID.test(x);

const integer = x => Number.isInteger(x) && x >= 0 && x <= 2147483647;

const list = x => Array.isArray(x) && x.length > 0 && x.length <= 30;

const checklist = x => list(x) && x.every(i => Number.isInteger(i) && i >= 0 && i < x.length) && new Set(x).size === x.length;

function selectRPC(name, a) {

    if (!Object.hasOwn(RPC, name) || !object(a)) throw fail();

    const r = RPC[name];

    if (Object.keys(a).sort().join('|') !== r.args.slice().sort().join('|')) throw fail();

    if (name === 'bulk_commercial_readiness') {
        // No request parameters; configuration only, never an order mutation.
    } else if (name === 'bulk_logistics') {
        if (!isId(a.p_order_id) || !isId(a.p_actor_id) || !['staff','customer'].includes(a.p_actor_kind) ||
            !['read','claim','bind','sync','complete'].includes(a.p_action) ||
            !/^[A-Za-z0-9-]{4,100}$/.test(a.p_tracking_number || '') ||
            (['read','claim'].includes(a.p_action) ? a.p_snapshot !== null : !object(a.p_snapshot))) throw fail();
    } else if (name === 'jcn_order_private.bulk_customer_summary_gateway_v1') {
        if (!isId(a.p_order_id) || !isId(a.p_customer_id)) throw fail();
    } else if (name === 'jcn_order_private.bulk_pending_colors_gateway_v1') {
        if (!isId(a.p_actor_id)) throw fail();
    } else if (name === 'jcn_order_private.bulk_customer_cancel_gateway_v1') {

        if (
            !isId(a.p_order_id) ||
            !isId(a.p_customer_id)
        ) throw fail();

    } else if (name === 'jcn_order_private.bulk_admin_expire_gateway_v1') {

        if (
            !isId(a.p_order_id) ||
            !isId(a.p_actor_id)
        ) throw fail();

    } else if (['bulk_refund_authorize','bulk_refund_finalize','bulk_refund_inventory'].includes(name)) {
        if (!isId(a.p_order_id) || !isId(a.p_actor_id)) throw fail();
        if (name==='bulk_refund_inventory' && (!['all-reusable','none-reusable'].includes(a.p_disposition) || !list(a.p_expected_items) || !a.p_expected_items.every(object) || !checklist(a.p_checked) || a.p_checked.length!==a.p_expected_items.length)) throw fail();
    } else if (r.type === 'checkout') {

        if (
            !isId(a.p_customer_id) ||
            !isId(a.p_review_id) ||
            a.p_request_id !== a.p_review_id ||
            !integer(a.p_version) ||
            a.p_version === 0 ||
            !object(a.p_expected_design) ||
            !object(a.p_expected_address) ||
            !object(a.p_payload) ||
            a.p_payload.user_id !== a.p_customer_id ||
            a.p_payload.payment_method !== 'PayPal'
        ) throw fail();

    } else {

        if (!isId(a.p_order_id) || !isId(a.p_actor_id)) throw fail();

        if (name === 'jcn_order_private.bulk_confirm_colors_v1') {

            if (
                !list(a.p_expected_items) ||
                !a.p_expected_items.every(object) ||
                !checklist(a.p_checked) ||
                a.p_checked.length !== a.p_expected_items.length
            ) throw fail();

        } else if (
            !integer(a.p_revision) ||
            !['verify-order','start','ready','release'].includes(a.p_action) ||
            (
                ['verify-order','release'].includes(a.p_action)
                    ? typeof a.p_key !== 'string' ||
                      !/^[A-Za-z0-9_-]{16,128}$/.test(a.p_key)
                    : a.p_key !== null
            ) ||
            (
                a.p_action === 'ready'
                    ? !checklist(a.p_checked)
                    : a.p_checked !== null
            )
        ) throw fail();
    }

    const values = r.args.map((k,i) =>
        r.json.includes(i) && a[k] !== null
            ? JSON.stringify(a[k])
            : a[k]
    );

    if (values.some(v => typeof v === 'string' && v.length > 524288)) throw fail();

    return {
        type: r.type,
        sql: r.sql,
        values
    };
}

// =========================================================
// DEDICATED DATABASE WORKFLOW
// =========================================================

function createWorkflowDb({
    env = process.env,
    Client,
    readFile = fs.readFileSync,
    mode = 'full'
} = {}) {

    if (!['prepayment','full','summary'].includes(mode)) throw fail();

    // MAIN DATABASE AND LOCAL ENVIRONMENT VALIDATION

    const safe = () => {

        if (
            !require('./jcn-production-origin.cjs').environment(env) ||
            env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
            env.SUPABASE_URL !== MAIN ||
            env.JCN_STUDIO_V2_MAIN_SUPABASE_URL !== MAIN
        ) throw fail();
    };

    // SEPARATE PREPAYMENT AND FULL WORKFLOW GATES

    const gate = name => {
        if (name === 'bulk_logistics' && (mode !== 'full' || !require('./jcn-bulk-logistics.cjs').enabled(env))) throw fail();
        // B7.7 refund-only gate. Never add refund calls to prepayment allowlist.
        if (['bulk_refund_authorize','bulk_refund_finalize','bulk_refund_inventory'].includes(name) && (mode!=='full' || env.JCN_BULK_REFUND_ENABLED!=='true')) throw fail();

        safe();

        if (!Object.hasOwn(RPC, name)) throw fail();

        // B7.13C: summary has its own read-only route, not a mutation release.
        if (mode === 'summary') {
            if (!['jcn_order_private.bulk_customer_summary_gateway_v1','bulk_commercial_readiness'].includes(name) ||
                !(env.JCN_BULK_PREPAYMENT_ENABLED === 'true' ||
                  (env.JCN_BULK_LIVE_ENABLED === 'true' && env.JCN_BULK_ONE_PESO_OWNER_APPROVED === 'true'))) throw fail();
            return;
        }

        if (mode === 'prepayment') {

            if (
                env.JCN_BULK_PREPAYMENT_ENABLED !== 'true' ||
                env.JCN_BULK_LIVE_ENABLED === 'true' ||
                !PREPAYMENT_RPC.has(name)
            ) throw fail();

            return;
        }

        if (
            env.JCN_BULK_LIVE_ENABLED !== 'true' ||
            env.JCN_BULK_ONE_PESO_OWNER_APPROVED !== 'true'
        ) throw fail();
    };

    // =====================================================
    // DATABASE TRANSACTION EXECUTION
    // =====================================================

    async function tx(type, probe, work, name) {

        safe();

        if (!probe) gate(name);

        if (!Object.hasOwn(ROLES,type)) throw fail();

        const r = ROLES[type];

        if (
            !env[r.password]
        ) throw fail();

        let c;
        let connected = false;
        let begun = false;

        try {

            const ca = require('./jcn-production-origin.cjs').certificate(env,readFile);

            if (
                typeof ca !== 'string' ||
                !ca.includes('-----BEGIN CERTIFICATE-----')
            ) throw fail();

            const C = Client || require('pg').Client;

            c = new C({

                host: HOST,

                port: 5432,

                database: 'postgres',

                user: r.login + '.' + REF,

                password: env[r.password],

                ssl: {
                    ca,
                    rejectUnauthorized: true,
                    servername: HOST,
                    checkServerIdentity:
                        (_h,cert) => tls.checkServerIdentity(HOST,cert)
                },

                sslnegotiation: 'postgres',

                connectionTimeoutMillis: 12000,

                query_timeout: 20000,

                application_name: 'jcn-bulk-workflow',

                options: ''
            });

            c.on('error',()=>{});

            await c.connect();

            connected = true;

            await c.query(
                probe ? 'BEGIN READ ONLY' : 'BEGIN'
            );

            begun = true;

            await c.query(
                "SET LOCAL statement_timeout='15s'"
            );

            await c.query(
                "SET LOCAL lock_timeout='3s'"
            );

            // VERIFY DEDICATED LOGIN AND DATABASE ROLE

            const identity = async role => {

                const x = (
                    await c.query(
                        'SELECT session_user::text AS login,current_user::text AS role,current_database() AS db'
                    )
                ).rows[0];

                if (
                    x?.login !== r.login ||
                    x.role !== role ||
                    x.db !== 'postgres'
                ) throw fail();
            };

            await identity(r.login);

            await c.query(
                'SET LOCAL ROLE ' + r.role
            );

            await identity(r.role);

            if (!probe) gate(name);

            const value = await work(c);

            if (!probe) gate(name);

            const end = await c.query(
                probe ? 'ROLLBACK' : 'COMMIT'
            );

            begun = false;

            if (
                end.command !==
                (probe ? 'ROLLBACK' : 'COMMIT')
            ) throw fail();

            if (probe) await identity(r.login);

            return value;

        } catch {

            if (connected && begun) {

                try {
                    await c.query('ROLLBACK');
                } catch {}
            }

            throw fail();

        } finally {

            if (c) {

                try {
                    await c.end();
                } catch {}
            }
        }
    }

    // =====================================================
    // DATABASE API
    // =====================================================

    return Object.freeze({

        async invoke(name,args) {

            gate(name);

            const p = selectRPC(name,args);

            return tx(

                p.type,

                mode === 'summary',

                async c => {
                    if (mode === 'summary') gate(name);

                    const r = await c.query(
                        p.sql,
                        p.values
                    );

                    if (
                        r.rows.length !== 1 ||
                        !object(r.rows[0].data)
                    ) throw fail();

                    if (mode === 'summary') gate(name);
                    return r.rows[0].data;
                },

                name
            );
        },

        // Existing disabled-state diagnostic only.
        // Not an activation probe.

        async probe(type) {
            if (mode === 'summary') throw fail();

            return tx(type,true,async c => {

                const own = type === 'checkout'

                    ? [
                        'jcn_order_private.bulk_checkout_gateway_v1(uuid,uuid,integer,uuid,jsonb,jsonb,jsonb)'
                    ]

                    : [
                        'jcn_order_private.bulk_color_gateway_v1(uuid,uuid,jsonb,jsonb)',
                        'jcn_order_private.bulk_staff_gateway_v1(uuid,uuid,text,integer,text,jsonb)'
                    ];

                const denied = [

                    'public.jcn_inventory_create_order(jsonb)',

                    'public.jcn_bulk_production_commit_v1(uuid,uuid,integer,uuid,jsonb,jsonb,jsonb)',

                    'jcn_order_private.bulk_b51_staff_action_v1(uuid,uuid,text,integer,text,jsonb)',

                    'jcn_order_private.bulk_confirm_colors_v1(uuid,uuid,jsonb,jsonb)',

                    ...(type === 'checkout'

                        ? [
                            'jcn_order_private.bulk_color_gateway_v1(uuid,uuid,jsonb,jsonb)',
                            'jcn_order_private.bulk_staff_gateway_v1(uuid,uuid,text,integer,text,jsonb)'
                        ]

                        : [
                            'jcn_order_private.bulk_checkout_gateway_v1(uuid,uuid,integer,uuid,jsonb,jsonb,jsonb)'
                        ])
                ];

                const x = (

                    await c.query(

                        `SELECT
                        (SELECT bool_and(has_function_privilege(current_user,f,'EXECUTE'))
                         FROM unnest($1::text[]) f) AS allowed,

                        (SELECT bool_and(NOT has_function_privilege(current_user,f,'EXECUTE'))
                         FROM unnest($2::text[]) f) AS denied,

                        NOT pg_has_role(session_user,'jcn_bulk_checkout_executor_v1','MEMBER')
                        AND NOT pg_has_role(session_user,'jcn_bulk_staff_executor_v1','MEMBER')
                        AND NOT pg_has_role(session_user,'jcn_bulk_payment_executor_v1','MEMBER')
                        AS isolated,

                        NOT has_any_column_privilege(
                            current_user,
                            'public.orders',
                            'SELECT,INSERT,UPDATE'
                        ) AS raw_blocked`,

                        [own,denied]
                    )

                ).rows[0];

                if (
                    !x ||
                    ['allowed','denied','isolated','raw_blocked']
                        .some(k => x[k] !== true)
                ) throw fail();

                const probes = type === 'checkout'

                    ? [[
                        'SELECT jcn_order_private.bulk_checkout_gateway_v1(NULL,NULL,NULL,NULL,NULL,NULL,NULL)',
                        'Bulk checkout is disabled'
                    ]]

                    : [

                        [
                            'SELECT jcn_order_private.bulk_color_gateway_v1(NULL,NULL,NULL,NULL)',
                            'Bulk workflow disabled'
                        ],

                        [
                            'SELECT jcn_order_private.bulk_staff_gateway_v1(NULL,NULL,NULL,NULL,NULL,NULL)',
                            'Bulk workflow disabled'
                        ]
                    ];

                for (const [sql,message] of probes) {

                    await c.query(
                        'SAVEPOINT disabled_probe'
                    );

                    let expected = false;

                    try {

                        await c.query(sql);

                    } catch (e) {

                        expected =
                            e.code === '55000' &&
                            e.message === message;
                    }

                    await c.query(
                        'ROLLBACK TO SAVEPOINT disabled_probe'
                    );

                    await c.query(
                        'RELEASE SAVEPOINT disabled_probe'
                    );

                    if (!expected) throw fail();
                }

                return true;
            });
        }
    });
}

module.exports = {
    createWorkflowDb
};

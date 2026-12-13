"use strict";

const {
    verifyProductionEnvironment
} = require("./jcn-studio-v2-bulk-production-gate");

const CONTRACT = Object.freeze({
    version: 1,
    environment: "live",
    currency: "PHP",
    identity: "jcn-bulk-main-production-v1"
});

const RPC = Object.freeze({
    contract: "jcn_bulk_production_contract_v1",
    checkout: "jcn_bulk_production_commit_v1",
    claim: "jcn_bulk_production_claim_v1",
    payment: "jcn_bulk_production_payment_v1",
    reconciliation: "jcn_bulk_production_reconciliation_v1",
    staff: "jcn_bulk_production_staff_v1",
    refund: "jcn_bulk_production_refund_v1",
    report: "jcn_bulk_production_financial_report_v1",
    closure: "jcn_bulk_production_close_refund_v1",
    refundStatus: "jcn_bulk_production_refund_status_v1",
    staffView: "jcn_bulk_production_staff_view_v1"
});

function unavailable() {
    const error = new Error(
        "Verified production database contract unavailable."
    );

    error.status = 503;
    return error;
}

function validateContract(data) {
    return Boolean(
        data &&
        data.version === CONTRACT.version &&
        data.identity === CONTRACT.identity &&
        data.environment === CONTRACT.environment &&
        data.currency === CONTRACT.currency &&
        data.ready === true
    );
}

async function verifyDatabaseContract({
    supabase,
    env = process.env
}) {
    verifyProductionEnvironment({ supabase, env });

    try {
        const { data, error } = await supabase.rpc(
            RPC.contract
        );

        if (error || !validateContract(data)) {
            throw unavailable();
        }

        return CONTRACT;

    } catch {
        throw unavailable();
    }
}

module.exports = {
    CONTRACT,
    RPC,
    validateContract,
    verifyDatabaseContract
};

'use strict';

// JCN Studio V2 — Authenticated Designer Review Route
// Route registration only. Does not enable persistence by itself.

const {
  validateReviewRequest,
  ReviewContractError
} = require('../services/jcn-studio-v2-review-contract');

const {
  SubmissionError
} = require('../repositories/jcn-studio-v2-review-repository');

function registerJCNStudioV2DesignerReview({
  app,
  verifyCustomerToken,
  repository
}) {
  if (
    !app ||
    typeof app.post !== 'function' ||
    typeof verifyCustomerToken !== 'function'
  ) {
    throw new TypeError(
      'Express app and customer authentication middleware are required.'
    );
  }

  app.post(
    '/api/customer/studio-v2/designer-review',
    verifyCustomerToken,
    async (req, res) => {
      res.set('Cache-Control', 'no-store');

      try {
        const customerId = req.customer?.id;

        if (!customerId) {
          return res.status(401).json({
            success: false,
            message: 'Customer authentication required.'
          });
        }

        // Always validate client data before persistence.
        const selection = validateReviewRequest(req.body);

        // Fail closed if secure persistence is unavailable.
        if (
          !repository ||
          typeof repository.createSubmission !== 'function'
        ) {
          return res.status(503).json({
            success: false,
            message:
              'Designer review submission is not configured yet. ' +
              'Your design has not been submitted.'
          });
        }

        const result = await repository.createSubmission({
          customerId,
          selection
        });

        if (
          !result ||
          !result.id ||
          result.status !== 'Submitted'
        ) {
          throw new Error(
            'Designer submission persistence was not confirmed.'
          );
        }

        return res.status(201).json({
          success: true,
          submission: {
            id: String(result.id),
            status: 'Submitted'
          }
        });

      } catch (error) {
        // Expected validation and repository failures.
        if (
          error instanceof ReviewContractError ||
          error instanceof SubmissionError
        ) {
          const status = Number(error.statusCode);

          return res.status(
            Number.isInteger(status) &&
            status >= 400 &&
            status <= 599
              ? status
              : 400
          ).json({
            success: false,
            message: error.message
          });
        }

        // Do not expose internal database or storage details.
        console.error(
          'Studio V2 designer review submission failed:',
          error
        );

        return res.status(503).json({
          success: false,
          message:
            'Designer review could not be saved. ' +
            'Your design has not been submitted.'
        });
      }
    }
  );
}

module.exports = registerJCNStudioV2DesignerReview;

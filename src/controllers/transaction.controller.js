const transactionModel = require("../models/transaction.model");
const ledgerModel = require("../models/ledger.model");
const accountModel = require("../models/account.model");
const userModel = require("../models/user.model");
const emailService = require("../services/email.service");
const mongoose = require("mongoose");

/**
 * - Create a new transaction
 * THE 10-STEP TRANSFER FLOW:
 * 1. Vlaidate request
 * 2. Validate idempotency key
 * 3. Check account status
 * 4. Derive sender balance from ledger
 * 5. Create transaction (PENDING)
 * 6. Create DEBIT ledger entry
 * 7. Create CREDIT ledger entry
 * 8. Mark transaction COMPLETED
 * 9. Commit MongoDB session
 * 10. Send email notification
 */

async function createTransaction(req, res) {
  /**
   * 1. Validate request
   */

  const { fromAccount, toAccount, amount, idempotencyKey } = req.body;

  if (!fromAccount || !toAccount || !amount || !idempotencyKey) {
    return res.status(400).json({
      message: "FromAccount, toAccount, amount and idempotencyKey are required",
    });
  }

  if (!(Number(amount) > 0)) {
    return res.status(400).json({
      message: "Amount must be greater than zero",
    });
  }

  if (String(fromAccount) === String(toAccount)) {
    return res.status(400).json({
      message: "fromAccount and toAccount must be different",
    });
  }

  const fromUserAccount = await accountModel.findOne({
    _id: fromAccount,
    user: req.user._id,
  });

  const toUserAccount = await accountModel.findOne({
    _id: toAccount,
  });

  if (!fromUserAccount || !toUserAccount) {
    return res.status(400).json({
      message: "Invalid fromAccount or toAccount",
    });
  }

  /**
   * 2. Validate idempotency key
   */

  const isTransactionAlreadyExists = await transactionModel.findOne({
    idempotencyKey: idempotencyKey,
  });

  if (isTransactionAlreadyExists) {
    if (isTransactionAlreadyExists.status === "COMPLETED") {
      return res.status(200).json({
        message: "Transaction already processed",
        transaction: isTransactionAlreadyExists,
      });
    }

    if (isTransactionAlreadyExists.status === "PENDING") {
      return res.status(200).json({
        message: "Transaction is still processing",
      });
    }

    if (isTransactionAlreadyExists.status === "FAILED") {
      return res.status(200).json({
        message: "Transaction processing failed, please retry",
      });
    }

    if (isTransactionAlreadyExists.status === "REVERSED") {
      return res.status(200).json({
        message: "Transaction was reversed, please retry",
      });
    }
  }

  /**
   * 3. Check account status
   */

  if (
    fromUserAccount.status !== "ACTIVE" ||
    toUserAccount.status !== "ACTIVE"
  ) {
    return res.status(400).json({
      message:
        "Both fromAccount and toAccount must be ACTIVE or to process transaction",
    });
  }

  /**
   * 4. Derive sender balance from ledger
   */

  const balance = await fromUserAccount.getBalance();

  if (balance < amount) {
    return res.status(400).json({
      message: `Insufficient balance. Current balance is ${balance}. Requested amount is ${amount}.`,
    });
  }

    let transaction;

  try {
    await mongoose.connection.transaction(async (session) => {
      // Lock the sender's account row. A second transfer from the same
      // account conflicts here and is retried automatically.
      await accountModel.updateOne(
        { _id: fromAccount },
        { $inc: { lockVersion: 1 } },
        { session },
      );

      // Balance check now happens inside the transaction
      const currentBalance = await fromUserAccount.getBalance(session);
      if (currentBalance < amount) {
        const err = new Error("INSUFFICIENT_FUNDS");
        err.balance = currentBalance;
        throw err;
      }

      const [tx] = await transactionModel.create(
        [{ fromAccount, toAccount, amount, idempotencyKey, status: "COMPLETED" }],
        { session },
      );

      await ledgerModel.create(
        [
          { account: fromAccount, amount, transaction: tx._id, type: "DEBIT" },
          { account: toAccount, amount, transaction: tx._id, type: "CREDIT" },
        ],
        { session, ordered: true },
      );

      transaction = tx;
    });
  } catch (error) {
    if (error.message === "INSUFFICIENT_FUNDS") {
      return res.status(400).json({
        message: `Insufficient balance. Current balance is ${error.balance}. Requested amount is ${amount}.`,
      });
    }

    // Change (c): same idempotency key arrived twice at the same moment
    if (error.code === 11000) {
      const existing = await transactionModel.findOne({ idempotencyKey });
      return res.status(200).json({
        message: "Transaction already processed",
        transaction: existing,
      });
    }

    console.error("Transfer error:", error);
    return res.status(400).json({
      message: "Transaction could not be completed, please retry after sometime",
    });
  }

  /**
   * 10. Send email notification
   */

  await emailService.sendTransactionEmail(
    req.user.email,
    req.user.name,
    amount,
    toAccount,
  );

  return res.status(201).json({
    message: "Transaction completed successfully.",
    transaction: transaction,
  });
}

async function createInitialFundsTransaction(req, res) {
  const { toAccount, amount, idempotencyKey } = req.body;

  if (!toAccount || !amount || !idempotencyKey) {
    return res.status(400).json({
      message: "toAccount, amount and idempotencyKey are required",
    });
  }

  try {
    const systemUser = await userModel
      .findOne({ systemUser: true })
      .select("+systemUser");

    if (!systemUser) {
      return res.status(400).json({
        message: "System user not found",
      });
    }

    const fromUserAccount = await accountModel.findOne({
      user: systemUser._id,
    });

    if (!fromUserAccount) {
      return res.status(400).json({
        message: "System user account not found",
      });
    }

    const toUserAccount = await accountModel.findOne({
      _id: toAccount,
    });

    if (!toUserAccount) {
      return res.status(400).json({
        message: "Invalid destination account",
      });
    }

    const existingTransaction = await transactionModel.findOne({
      idempotencyKey,
    });

    if (existingTransaction) {
      return res.status(200).json({
        message: "Transaction already processed",
        transaction: existingTransaction,
      });
    }

    const session = await mongoose.startSession();
    session.startTransaction();

    const transaction = new transactionModel({
      fromAccount: fromUserAccount._id,
      toAccount,
      amount,
      idempotencyKey,
      status: "PENDING",
    });

    const debitLedgerEntry = await ledgerModel.create(
      [
        {
          account: fromUserAccount._id,
          amount: amount,
          transaction: transaction._id,
          type: "DEBIT",
        },
      ],
      { session },
    );

    const creditLedgerEntry = await ledgerModel.create(
      [
        {
          account: toAccount,
          amount: amount,
          transaction: transaction._id,
          type: "CREDIT",
        },
      ],
      { session },
    );

    transaction.status = "COMPLETED";
    await transaction.save({ session });

    await session.commitTransaction();
    session.endSession();

    return res.status(201).json({
      message: "Initial funds transaction completed successfully.",
      transaction: transaction,
    });
  } catch (error) {
    console.error("Initial funds error:", error);

    return res.status(500).json({
      message: "Internal server error",
      error: error.message,
    });
  }
}

/**
 * - Get transaction history of the logged-in user
 * - GET /api/transactions
 * - Returns every transaction that touches one of the user's accounts
 */
async function getUserTransactions(req, res) {
  const accounts = await accountModel.find({ user: req.user._id }).select("_id");
  const ids = accounts.map((a) => a._id);

  const transactions = await transactionModel
    .find({ $or: [{ fromAccount: { $in: ids } }, { toAccount: { $in: ids } }] })
    .sort({ createdAt: -1 })
    .limit(100);

  return res.status(200).json({ transactions });
}

module.exports = {
  createTransaction,
  createInitialFundsTransaction,
  getUserTransactions,
};

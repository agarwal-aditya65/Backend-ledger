/**
 * Creates the system (treasury) user and its account.
 * Safe to run more than once.
 *
 *   npm run seed:system
 *
 * Optional .env values:
 *   SYSTEM_EMAIL     (default: treasury@ledger.local)
 *   SYSTEM_PASSWORD  (default: treasury-change-me)
 */
require("dotenv").config()
const mongoose = require("mongoose")
const userModel = require("../src/models/user.model")
const accountModel = require("../src/models/account.model")

async function main() {
    await mongoose.connect(process.env.MONGO_URI)

    const email = (process.env.SYSTEM_EMAIL || "treasury@ledger.local").toLowerCase()
    const password = process.env.SYSTEM_PASSWORD || "treasury-change-me"

    let user = await userModel.findOne({ email }).select("+systemUser")

    if (!user) {
        user = await userModel.create({ email, password, name: "System Treasury", systemUser: true })
        console.log("Created system user:", email)
    } else if (!user.systemUser) {
        // Existing normal user: flip the flag directly (the schema marks it immutable)
        await userModel.collection.updateOne({ _id: user._id }, { $set: { systemUser: true } })
        console.log("Marked existing user as system user:", email)
    } else {
        console.log("System user already exists:", email)
    }

    let account = await accountModel.findOne({ user: user._id })
    if (!account) {
        account = await accountModel.create({ user: user._id })
        console.log("Created treasury account:", account._id.toString())
    } else {
        console.log("Treasury account already exists:", account._id.toString())
    }

    console.log("\nLog in with:", email, "/", password)
    await mongoose.disconnect()
}

main().catch((err) => { console.error(err); process.exit(1) })

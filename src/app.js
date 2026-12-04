const express = require("express")
const path = require("path")
const cookieParser = require("cookie-parser")


const app = express()

app.use(express.json())
app.use(cookieParser())

/**
* - Serve the frontend (same origin as the API, so the auth cookie just works)
*/
app.use(express.static(path.join(__dirname, "..", "frontend")))

/**
* - Routes required
*/

const authRouter = require("./routes/auth.routes")
const accountRouter = require("./routes/account.routes")
const transactionRoutes = require("./routes/transaction.routes")

/**
* - Use Routes
*/

app.get("/health",(req,res)=>{
    res.send("Ledger service is up and running.")
})
app.use("/api/auth", authRouter)
app.use("/api/accounts",accountRouter)
app.use("/api/transactions",transactionRoutes)


module.exports = app
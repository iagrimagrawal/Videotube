import dotenv from 'dotenv';
dotenv.config();
import mongoose from "mongoose";
import { DB_NAME } from "../constants.js";


const connectDB = async() =>{
    try{
       const connectionInstance = await mongoose.connect(process.env.MONGODB_URL);
       console.log(`\n MongoDB connected !! DB HOST: ${connectionInstance.connection.host}`);
    
    }catch(error){
        const errorType = error?.name || "UnknownError";
        console.error(`MongoDB connection failed (${errorType}).`);
        process.exit(1);

    }
}

export default connectDB;

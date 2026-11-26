import mongoose from "mongoose";
import { env } from "./env.js";

export async function connectToDatabase() {
  try {
    await mongoose.connect(env.mongodbUri);
    console.info("MongoDB connected successfully.");
  } catch (error) {
    console.error("MongoDB connection error:", error.message);
    throw error;
  }
}

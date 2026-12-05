import mongoose, { mongo } from "mongoose";
import mongooseAggregatePaginate from 'mongoose-aggregate-paginate-v2';
const videoSchema = new mongoose.Schema({
    videoFile:{
        type:String,
        required:true
    },
    videoFilePublicId:{
        type:String,
        required:true
    },
    thumbnail:{
        type:String,
        required:true
    },
    thumbnailPublicId:{
        type:String,
        required:true
    },
    owner:{
        type:mongoose.Schema.Types.ObjectId,
        ref:"User"
    },
    title:{
        type:String,
        required:true
    },
    description:{
        type:String,
        required:true
    },
    duration:{
        type:Number,
        required:true
    },
    views:{
        type:Number,
        default:0,
    },
    isPublished:{
        type:Boolean,
        default:true
    },
},{
    timestamps:true
})

videoSchema.plugin(mongooseAggregatePaginate)
videoSchema.index({ isPublished: 1, createdAt: -1 });
videoSchema.index({ isPublished: 1, views: -1, createdAt: -1 });

export const Video = mongoose.model('Video',videoSchema);

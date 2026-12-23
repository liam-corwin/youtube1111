const ytdl = require("@distube/ytdl-core");
ytdl.getInfo("https://www.youtube.com/watch?v=8B7mPjibRmE").then(info => {
    console.log("Success with getInfo");
}).catch(err => {
    console.error("Error with getInfo", err.message);
});

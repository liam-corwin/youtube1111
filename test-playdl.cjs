const play = require("play-dl");
play.video_info("https://www.youtube.com/watch?v=8B7mPjibRmE").then(info => {
    console.log("Success with play-dl");
}).catch(err => {
    console.error("Error with play-dl", err.message);
});

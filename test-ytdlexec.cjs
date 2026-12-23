const youtubedl = require("youtube-dl-exec");
youtubedl("https://www.youtube.com/watch?v=8B7mPjibRmE", {
    dumpJson: true,
    noWarnings: true,
    noCallHome: true,
    noCheckCertificate: true,
    preferFreeFormats: true,
    youtubeSkipDashManifest: true,
    referer: "https://www.youtube.com/"
}).then(output => {
    console.log("Success with youtube-dl-exec");
}).catch(err => {
    console.error("Error with youtube-dl-exec", err.message);
});

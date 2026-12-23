const YouTube = require("youtube-sr").default;
YouTube.getChannel("https://www.youtube.com/@Tazura_officiel")
  .then(channel => {
    console.log("Channel Name:", channel.name);
    console.log("Videos count:", channel.videos.length);
    console.log("First video:", channel.videos[0]?.title);
  })
  .catch(console.error);

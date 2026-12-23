const yts = require('yt-search');
yts({ query: '@Tazura_officiel' }).then(r => {
   const channels = r.channels;
   console.log("Found channels:", channels.length);
   if (channels.length > 0) {
       console.log("First channel ID:", channels[0].id);
   }
}).catch(console.error);

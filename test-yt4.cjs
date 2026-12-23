const ytChannelInfo = require('yt-channel-info');
ytChannelInfo.getChannelInfo({ channelId: '@Tazura_officiel' }).then((res) => {
    console.log(res.author);
}).catch(console.error);

ytChannelInfo.getChannelVideos({ channelId: '@Tazura_officiel' }).then((res) => {
    console.log(res.items.length);
    console.log(res.items[0]);
}).catch(console.error);

const ytChannelInfo = require('yt-channel-info');
ytChannelInfo.getChannelVideos({ channelId: 'UCzpcFgJFL6VhOfNuUl21GwA' }).then(res => {
    console.log(res.items.slice(0,2).map(v => v.title));
}).catch(console.error);

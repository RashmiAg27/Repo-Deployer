const express = require('express')
const { generateSlug } = require('random-word-slugs')
const { ECSClient, RunTaskCommand } = require('@aws-sdk/client-ecs')
const { Server } = require('socket.io')
const Redis = require('ioredis')
const { randomUUID } = require('crypto')

const app = express()
const PORT = 9000

const subscriber = new Redis('')
// A connection in subscribe mode can't run other commands, so replay uses its own client
const redis = new Redis('')

const io = new Server({ cors: '*' })

const streamKey = deploymentId => `stream:logs:${deploymentId}`

io.on('connection', socket => {
    // Client sends { deploymentId, lastEventId }. Called on first subscribe, page refresh and socket reconnect.
    socket.on('subscribe', async ({ deploymentId, lastEventId } = {}) => {
        if (!deploymentId) return
        // Join the live room first so nothing is missed between replay and live.
        // The client dedups by event id, so overlap is safe.
        socket.join(`logs:${deploymentId}`)
        try {
            const entries = await redis.xrange(streamKey(deploymentId), lastEventId || '-', '+')
            for (const [id, fields] of entries) {
                if (id === lastEventId) continue
                const event = { id }
                for (let i = 0; i < fields.length; i += 2) event[fields[i]] = fields[i + 1]
                socket.emit('message', JSON.stringify(event))
            }
        } catch (err) {
            console.error('Replay failed', err)
        }
    })
})

io.listen(9002, () => console.log('Socket Server 9002'))

const ecsClient = new ECSClient({
    region: '',
    credentials: {
        accessKeyId: '',
        secretAccessKey: ''
    }
})

const config = {
    CLUSTER: '',
    TASK: ''
}

app.use(express.json())

app.post('/project', async (req, res) => {
    const { gitURL, slug } = req.body
    const projectSlug = slug ? slug : generateSlug()
    // One id per run, so redeploying the same slug never mixes logs
    const deploymentId = randomUUID()

    // Spin the container
    const command = new RunTaskCommand({
        cluster: config.CLUSTER,
        taskDefinition: config.TASK,
        launchType: 'FARGATE',
        count: 1,
        networkConfiguration: {
            awsvpcConfiguration: {
                assignPublicIp: 'ENABLED',
                subnets: ['', '', ''],
                securityGroups: ['']
            }
        },
        overrides: {
            containerOverrides: [
                {
                    name: 'builder-image',
                    environment: [
                        { name: 'GIT_REPOSITORY__URL', value: gitURL },
                        { name: 'PROJECT_ID', value: projectSlug },
                        { name: 'DEPLOYMENT_ID', value: deploymentId }
                    ]
                }
            ]
        }
    })

    try {
        await ecsClient.send(command)
    } catch (err) {
        console.error('RunTask failed', err)
        return res.status(502).json({ status: 'failed', error: 'Could not start build task' })
    }

    return res.json({ status: 'queued', data: { projectSlug, deploymentId, url: `http://${projectSlug}.localhost:8000` } })

})

async function initRedisSubscribe() {
    console.log('Subscribed to logs....')
    subscriber.psubscribe('logs:*')
    subscriber.on('pmessage', (pattern, channel, message) => {
        // Live push. Events were already stored in the stream by the build server.
        io.to(channel).emit('message', message)
    })
}


initRedisSubscribe()

app.listen(PORT, () => console.log(`API Server Running..${PORT}`))
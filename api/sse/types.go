package sse

import (
	"encoding/json"
	"log"
	"sync"

	"github.com/gin-gonic/gin"
	"sean.lane.sh/api/claims"
)

// New event messages are broadcast to all registered client connection channels
type ClientChan chan string

// It keeps a list of clients those are currently attached
// and broadcasting events to those clients.
type SseServer struct {
	// Events are pushed to this channel by the main events-gathering routine
	Message chan Event

	// New client connections
	NewClients chan ClientChan

	// Closed client connections
	ClosedClients chan ClientChan

	// Total client connections
	TotalClients map[ClientChan]bool

	// Current Scores
	currentScores claims.ScoreData
	scoreMutex    sync.RWMutex

	enabled bool
}

type Event struct {
	Name     string `json:"name"`
	Metadata map[string]string
	Data     interface{} `json:"data"`
}

func (e Event) String() (string, error) {
	jsonBytes, err := json.Marshal(e)
	if err != nil {
		return "", err
	}

	return string(jsonBytes), nil
}

func trySend(client ClientChan, msg string) {
	select {
	case client <- msg:
	default:
		// Drop; slow client catches up on next update.
	}
}

// Listens to all incoming requests from clients.
// Handles addition and removal of clients and broadcast messages to clients.
func (s *SseServer) listen() {
	for {
		log.Printf("Listening for events")
		select {
		// Add new available client
		case client := <-s.NewClients:
			log.Printf("New client added")
			s.TotalClients[client] = true
			initialEvent, err := Event{Name: "initial_scores", Data: s.getScores()}.String()
			if err != nil {
				log.Printf("marshal initial_scores failed: %v", err)
			} else {
				trySend(client, initialEvent)
			}
			log.Printf("Client added. %d registered clients", len(s.TotalClients))

		// Remove closed client
		case client := <-s.ClosedClients:
			log.Printf("Closed client event received")
			delete(s.TotalClients, client)
			close(client)
			log.Printf("Removed client. %d registered clients", len(s.TotalClients))

		// Broadcast message to client
		case eventMsg := <-s.Message:
			log.Printf("Broadcasting message to %d clients", len(s.TotalClients))
			eventStr, err := eventMsg.String()
			if err != nil {
				log.Printf("marshal broadcast event failed: %v", err)
				continue
			}

			for clientMessageChan := range s.TotalClients {
				trySend(clientMessageChan, eventStr)
			}
		}
	}
}

// NewServer initializes the SSE hub. When enabled is false, listen() is not started
// and UpdateScores / Broadcast skip fanout (APP_SSE_ENABLED=false).
func NewServer(enabled bool) (s *SseServer) {
	s = &SseServer{
		Message:       make(chan Event, 1),
		NewClients:    make(chan ClientChan),
		ClosedClients: make(chan ClientChan),
		TotalClients:  make(map[ClientChan]bool),
		enabled:       enabled,
	}

	if enabled {
		go s.listen()
	}
	return
}

func (s *SseServer) Enabled() bool {
	return s.enabled
}

func SseHeadersMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Writer.Header().Set("Content-Type", "text/event-stream")
		c.Writer.Header().Set("Cache-Control", "no-cache")
		c.Writer.Header().Set("Connection", "keep-alive")
		c.Writer.Header().Set("Transfer-Encoding", "chunked")
		c.Next()
	}
}

func (s *SseServer) getScores() claims.ScoreData {
	s.scoreMutex.RLock()
	defer s.scoreMutex.RUnlock()
	scores := s.currentScores.GetCopy()
	return scores
}

func (s *SseServer) UpdateScores(newScores claims.ScoreData) {
	// use a mutex to avoid race conditions
	log.Printf("Updating scores")
	s.scoreMutex.Lock()
	log.Printf("Got write mutex")
	s.currentScores = newScores
	s.scoreMutex.Unlock()
	log.Printf("Finished updating scores")

	if !s.enabled {
		return
	}

	// Broadcast message to all clients (non-blocking on Message so a stalled listen cannot wedge refresh).
	select {
	case s.Message <- Event{Name: "scores_update", Data: s.getScores()}:
		log.Printf("Broadcasted scores update")
	default:
		log.Printf("Dropped scores update broadcast (hub busy)")
	}
}

func (s *SseServer) ServeHTTP() gin.HandlerFunc {
	return func(c *gin.Context) {
		// Initialize client channel
		clientChan := make(ClientChan)

		// Send new connection to event server
		s.NewClients <- clientChan

		defer func() {
			// Drain client channel so that it does not block. Server may keep sending messages to this channel
			go func() {
				for range clientChan {
				}
			}()
			// Send closed connection to event server
			s.ClosedClients <- clientChan
		}()

		c.Set("clientChan", clientChan)
		log.Println("Client connected")
		c.Next()
	}
}

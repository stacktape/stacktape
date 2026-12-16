package com.example.posts;

import static org.hamcrest.Matchers.is;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(PostController.class)
class PostControllerTests {

	@Autowired
	private MockMvc mvc;

	@MockitoBean
	private PostRepository posts;

	@Test
	void createsAPost() throws Exception {
		when(posts.save(any())).thenAnswer((call) -> call.getArgument(0));
		mvc.perform(post("/posts").contentType(MediaType.APPLICATION_JSON).content("{\"title\":\"Hello\"}"))
			.andExpect(status().isCreated())
			.andExpect(jsonPath("$.title", is("Hello")));
	}

	@Test
	void refusesAPostWithoutATitle() throws Exception {
		mvc.perform(post("/posts").contentType(MediaType.APPLICATION_JSON).content("{}"))
			.andExpect(status().isBadRequest());
	}

}
